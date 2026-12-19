import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.js";

const origin = "http://localhost:5173";

async function signIn(
  app: Awaited<ReturnType<typeof createApp>>,
  account: string,
) {
  const login = await app.inject("/auth/login");
  const attempt = login.cookies.find(
    (cookie) => cookie.name === "login_attempt",
  )!;
  const issuer = new URL(String(login.headers.location));
  issuer.searchParams.set("account", account);
  const authorization = await app.inject(issuer.pathname + issuer.search);
  const callback = new URL(String(authorization.headers.location));
  return app.inject({
    url: callback.pathname + callback.search,
    cookies: { login_attempt: attempt.value },
  });
}

test("OIDC login, protected task workflow, completion and restart persistence", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-test-"));
  const options = {
    database: join(folder, "test.sqlite"),
    origin,
    testOidc: true,
    environment: "test",
  };
  let app = await createApp(options);
  try {
    assert.equal((await app.inject("/api/tasks")).statusCode, 401);
    const login = await app.inject("/auth/login");
    assert.equal(login.statusCode, 302);
    const attempt = login.cookies.find(
      (cookie) => cookie.name === "login_attempt",
    )!;
    const issuer = new URL(String(login.headers.location));
    const chooser = await app.inject(issuer.pathname + issuer.search);
    assert.equal(chooser.statusCode, 200);
    assert.match(chooser.body, /Demo user 2/);
    issuer.searchParams.set("account", "first");
    const authorization = await app.inject(issuer.pathname + issuer.search);
    assert.equal(authorization.statusCode, 302);
    const callbackUrl = new URL(String(authorization.headers.location));
    const expired = await app.inject({
      url: callbackUrl.pathname + callbackUrl.search,
    });
    assert.equal(expired.statusCode, 302);
    assert.equal(expired.headers.location, "/?signin=expired");
    assert.equal((await app.inject("/api/tasks")).statusCode, 401);
    const callback = await app.inject({
      url: callbackUrl.pathname + callbackUrl.search,
      cookies: { login_attempt: attempt.value },
    });
    assert.equal(callback.statusCode, 302, callback.body);
    const session = callback.cookies.find(
      (cookie) => cookie.name === "session",
    )!;
    assert.equal(session.secure, true);
    assert.equal(session.httpOnly, true);
    const cookies = { session: session.value };
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          cookies,
          payload: { name: "Replace batteries" },
        })
      ).statusCode,
      403,
    );
    const created = await app.inject({
      method: "POST",
      url: "/api/tasks",
      cookies,
      headers: { origin },
      payload: { name: "Replace batteries" },
    });
    assert.equal(created.statusCode, 201, created.body);
    const task = created.json();
    const complete = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/complete`,
      cookies,
      headers: { origin },
    });
    assert.equal(complete.statusCode, 200, complete.body);
    assert.ok(complete.json().completed_at);
    const repeated = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/complete`,
      cookies,
      headers: { origin },
    });
    assert.equal(repeated.json().completed_at, complete.json().completed_at);
    await app.close();
    app = await createApp(options);
    const listed = await app.inject({ url: "/api/tasks", cookies });
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(listed.json(), [complete.json()]);
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/logout",
          cookies,
          headers: { origin },
        })
      ).statusCode,
      204,
    );
    assert.equal(
      (await app.inject({ url: "/api/tasks", cookies })).statusCode,
      401,
    );
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test("test issuer cannot be enabled in production", async () => {
  await assert.rejects(
    createApp({
      database: ":memory:",
      origin,
      testOidc: true,
      environment: "production",
    }),
  );
});

test("task mutations require authentication and reject invalid input", async () => {
  const app = await createApp({
    database: ":memory:",
    origin,
    testOidc: true,
    environment: "test",
  });
  try {
    const malformed = {
      method: "POST" as const,
      url: "/api/tasks",
      headers: { origin, "content-type": "application/json" },
      payload: "{",
    };
    assert.equal((await app.inject(malformed)).statusCode, 401);
    const login = await signIn(app, "first");
    const cookies = {
      session: login.cookies.find((cookie) => cookie.name === "session")!.value,
    };
    assert.equal((await app.inject({ ...malformed, cookies })).statusCode, 400);
    assert.equal(
      (
        await app.inject({
          ...malformed,
          cookies,
          headers: { ...malformed.headers, origin: "https://other.example" },
        })
      ).statusCode,
      403,
    );
    for (const payload of [
      { name: 123 },
      { name: "Check batteries", unexpected: true },
      { name: "Check batteries", due_date: 123 },
    ]) {
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/tasks",
            cookies,
            headers: { origin },
            payload,
          })
        ).statusCode,
        400,
      );
    }
    const created = await app.inject({
      method: "POST",
      url: "/api/tasks",
      cookies,
      headers: { origin },
      payload: { name: "Check batteries", due_date: null },
    });
    assert.equal(created.statusCode, 201);
    const task = created.json();
    const complete = (id: string) =>
      app.inject({
        method: "POST",
        url: `/api/tasks/${id}/complete`,
        cookies,
        headers: { origin },
      });
    for (const id of ["0", "-1", "1.0", "1e0", "9007199254740992", "abc"])
      assert.equal((await complete(id)).statusCode, 400);
    assert.equal((await complete(String(task.id + 1))).statusCode, 404);
    assert.deepEqual(
      (await app.inject({ url: "/api/tasks", cookies })).json(),
      [task],
    );
    assert.equal((await complete(String(task.id))).statusCode, 200);
  } finally {
    await app.close();
  }
});

test(
  "two users share tasks and receive authenticated WebSocket updates",
  { timeout: 10_000 },
  async () => {
    const app = await createApp({
      database: ":memory:",
      origin,
      testOidc: true,
      environment: "test",
    });
    try {
      const first = await signIn(app, "first");
      const second = await signIn(app, "second");
      assert.equal(first.statusCode, 302);
      assert.equal(second.statusCode, 302);
      const firstSession = first.cookies.find(
        (cookie) => cookie.name === "session",
      )!.value;
      const secondSession = second.cookies.find(
        (cookie) => cookie.name === "session",
      )!.value;
      const firstCookies = { session: firstSession };
      const secondCookies = { session: secondSession };
      const firstUser = (
        await app.inject({ url: "/api/me", cookies: firstCookies })
      ).json();
      const secondUser = (
        await app.inject({ url: "/api/me", cookies: secondCookies })
      ).json();
      assert.notEqual(firstUser.id, secondUser.id);
      for (const account of ["unlisted", "unverified", "changedSubject"]) {
        const denied = await signIn(app, account);
        assert.equal(denied.statusCode, 403);
        assert.equal(
          denied.cookies.some((cookie) => cookie.name === "session"),
          false,
        );
      }
      await assert.rejects(
        app.injectWS("/api/events", { headers: { origin } }),
      );
      await assert.rejects(
        app.injectWS("/api/events", {
          headers: {
            origin: "https://other.example",
            cookie: `session=${firstSession}`,
          },
        }),
      );
      const firstSocket = await app.injectWS("/api/events", {
        headers: { origin, cookie: `session=${firstSession}` },
      });
      const secondSocket = await app.injectWS("/api/events", {
        headers: { origin, cookie: `session=${secondSession}` },
      });
      const createdNotification = once(secondSocket, "message");
      const created = await app.inject({
        method: "POST",
        url: "/api/tasks",
        cookies: firstCookies,
        headers: { origin },
        payload: { name: "Check batteries" },
      });
      assert.equal(created.statusCode, 201);
      assert.equal(String((await createdNotification)[0]), "tasks-changed");
      assert.deepEqual(
        (
          await app.inject({ url: "/api/tasks", cookies: secondCookies })
        ).json(),
        [created.json()],
      );
      const completionNotification = once(firstSocket, "message");
      const completed = await app.inject({
        method: "POST",
        url: `/api/tasks/${created.json().id}/complete`,
        cookies: secondCookies,
        headers: { origin },
      });
      assert.equal(completed.statusCode, 200);
      assert.equal(String((await completionNotification)[0]), "tasks-changed");
      assert.equal(completed.json().completed_by_name, "Demo user 2");
      assert.deepEqual(
        (await app.inject({ url: "/api/tasks", cookies: firstCookies })).json(),
        [completed.json()],
      );
      const closed = once(secondSocket, "close");
      await app.inject({
        method: "POST",
        url: "/api/logout",
        cookies: secondCookies,
        headers: { origin },
      });
      await closed;
      const firstClosed = once(firstSocket, "close");
      firstSocket.terminate();
      await firstClosed;
    } finally {
      await app.close();
    }
  },
);
