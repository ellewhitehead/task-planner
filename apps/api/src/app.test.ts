import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openDatabase } from "./db.js";
import { nextDate } from "./recurrence.js";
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

test("production prohibits an HTTP public URL", async () => {
  await assert.rejects(
    createApp({
      database: ":memory:",
      origin,
      testOidc: false,
      environment: "production",
    }),
    /HTTPS PUBLIC_URL/,
  );
});

test("serves only the packaged frontend, and has no job or backup endpoint", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-web-test-"));
  const webRoot = join(folder, "web");
  await mkdir(join(webRoot, "assets"), { recursive: true });
  await writeFile(
    join(webRoot, "index.html"),
    "<!doctype html><h1>Packaged frontend</h1>",
  );
  await writeFile(
    join(webRoot, "assets", "app.js"),
    "console.log('synthetic');",
  );
  await writeFile(join(webRoot, "private.txt"), "synthetic private marker");
  await writeFile(
    join(webRoot, "assets", ".hidden"),
    "synthetic hidden marker",
  );
  const app = await createApp({
    database: ":memory:",
    origin,
    environment: "test",
    testOidc: true,
    webRoot,
  });
  try {
    const frontend = await app.inject("/");
    assert.equal(frontend.statusCode, 200);
    assert.match(frontend.body, /Packaged frontend/);
    assert.equal(frontend.headers["cache-control"], "no-store");
    const asset = await app.inject("/assets/app.js");
    assert.equal(asset.statusCode, 200);
    assert.match(asset.headers["content-type"] ?? "", /javascript/);
    assert.equal(asset.body, "console.log('synthetic');");
    for (const url of [
      "/private.txt",
      "/assets/../private.txt",
      "/assets/%2e%2e/private.txt",
      "/assets/%2e%2e%2fprivate.txt",
      "/assets/.hidden",
      "/assets/%2ehidden",
      "/assets/../api/tasks",
    ]) {
      const response = await app.inject(url);
      assert.ok(
        response.statusCode >= 400 && response.statusCode < 500,
        `Unexpected response for ${url}`,
      );
      assert.doesNotMatch(response.body, /synthetic (private|hidden) marker/);
    }
    assert.equal((await app.inject("/api/tasks")).statusCode, 401);
    assert.equal(
      (await app.inject({ method: "POST", url: "/internal/jobs/backup" }))
        .statusCode,
      404,
    );
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  }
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

test("recurring occurrences advance atomically, preserve history, support correction and safe undo", async () => {
  const app = await createApp({
    database: ":memory:",
    origin,
    testOidc: true,
    environment: "test",
  });
  try {
    const first = await signIn(app, "first");
    const second = await signIn(app, "second");
    const cookies = {
      session: first.cookies.find((cookie) => cookie.name === "session")!.value,
    };
    const secondCookies = {
      session: second.cookies.find((cookie) => cookie.name === "session")!
        .value,
    };
    const person = (
      await app.inject({ url: "/api/me", cookies: secondCookies })
    ).json().id;
    const create = async (mode: string) => {
      const result = await app.inject({
        method: "POST",
        url: "/api/tasks",
        cookies,
        headers: { origin },
        payload: {
          name: mode,
          due_date: "2024-01-31",
          recurrence: { mode, unit: "months", interval: 1 },
        },
      });
      assert.equal(result.statusCode, 201, result.body);
      return result.json();
    };
    const change = (id: number, action: string, payload: object) =>
      app.inject({
        method: "POST",
        url: `/api/tasks/${id}/${action}`,
        cookies,
        headers: { origin },
        payload,
      });
    const outstanding = async (series: string) => {
      const list = (
        await app.inject({ url: "/api/tasks", cookies })
      ).json() as {
        id: number;
        series_id: string;
        due_date: string;
        version: number;
        completed_at: string | null;
        skipped_at: string | null;
      }[];
      const current = list.filter(
        (task) =>
          task.series_id === series && !task.completed_at && !task.skipped_at,
      );
      assert.equal(current.length, 1);
      return current[0];
    };
    const fixed = await create("fixed");
    const two = await Promise.all([
      change(fixed.id, "complete", {
        version: 0,
        completion_date: "2024-02-11",
        completed_by: person,
      }),
      change(fixed.id, "complete", {
        version: 0,
        completion_date: "2024-02-11",
        completed_by: person,
      }),
    ]);
    assert.deepEqual(
      two.map((result) => result.statusCode),
      [200, 200],
    );
    assert.equal(two[0].json().completed_by, person);
    assert.equal(two[0].json().completion_date, "2024-02-11");
    assert.equal(
      (
        await change(fixed.id, "complete", {
          version: 0,
          completion_date: "2024-02-12",
          completed_by: person,
        })
      ).statusCode,
      409,
    );
    assert.equal(
      (
        await change(fixed.id, "complete", {
          version: 0,
          completion_date: "2024-02-11",
        })
      ).statusCode,
      409,
    );
    const february = await outstanding(fixed.series_id);
    assert.equal(february.due_date, "2024-02-29");
    assert.equal(
      (
        await change(february.id, "reschedule", {
          version: 0,
          due_date: "2024-03-08",
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await change(february.id, "skip", { version: 0 })).statusCode,
      409,
    );
    assert.equal(
      (await change(february.id, "skip", { version: 1 })).statusCode,
      200,
    );
    assert.equal((await outstanding(fixed.series_id)).due_date, "2024-03-31");
    assert.equal(
      (await change(fixed.id, "undo", { version: 1 })).statusCode,
      409,
    );
    const undo = await change(february.id, "undo", { version: 2 });
    assert.equal(undo.statusCode, 200, undo.body);
    assert.equal((await outstanding(fixed.series_id)).id, february.id);
    assert.equal(
      (await change(february.id, "complete", { version: 1 })).statusCode,
      409,
    );

    const after = await create("after_completion");
    assert.equal(
      (
        await change(after.id, "complete", {
          version: 0,
          completion_date: "9999-01-01",
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await change(after.id, "complete", {
          version: 0,
          completion_date: "2024-02-10",
        })
      ).statusCode,
      200,
    );
    assert.equal((await outstanding(after.series_id)).due_date, "2024-03-10");
    assert.equal(
      (
        await change(after.id, "correct", {
          version: 1,
          completion_date: "2024-02-29",
          completed_by: person,
        })
      ).statusCode,
      200,
    );
    assert.equal((await outstanding(after.series_id)).due_date, "2024-03-29");
    assert.equal(
      (
        await change(after.id, "correct", {
          version: 1,
          completion_date: "2024-02-28",
        })
      ).statusCode,
      409,
    );
    const upcoming = await outstanding(after.series_id);
    assert.equal(
      (await change(upcoming.id, "skip", { version: upcoming.version }))
        .statusCode,
      200,
    );
    assert.equal((await outstanding(after.series_id)).due_date, "2024-04-29");
    const monthly = await create("after_completion");
    assert.equal(
      (await change(monthly.id, "skip", { version: 0 })).statusCode,
      200,
    );
    const clamped = await outstanding(monthly.series_id);
    assert.equal(clamped.due_date, "2024-02-29");
    assert.equal(
      (
        await change(clamped.id, "reschedule", {
          version: 0,
          due_date: "2024-03-15",
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await change(clamped.id, "skip", { version: 1 })).statusCode,
      200,
    );
    const march = await outstanding(monthly.series_id);
    assert.equal(march.due_date, "2024-03-31");
    assert.equal(
      (
        await change(march.id, "complete", {
          version: 0,
          completion_date: "2024-05-31",
        })
      ).statusCode,
      200,
    );
    const june = await outstanding(monthly.series_id);
    assert.equal(june.due_date, "2024-06-30");
    assert.equal(
      (await change(june.id, "skip", { version: 0 })).statusCode,
      200,
    );
    assert.equal((await outstanding(monthly.series_id)).due_date, "2024-07-31");
    // Corrected actual completion day establishes the monthly anchor even after clamping.
    const corrected = await create("after_completion");
    assert.equal(
      (
        await change(corrected.id, "complete", {
          version: 0,
          completion_date: "2024-01-20",
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await change(corrected.id, "correct", {
          version: 1,
          completion_date: "2024-01-31",
        })
      ).statusCode,
      200,
    );
    const clampedCorrection = await outstanding(corrected.series_id);
    assert.equal(clampedCorrection.due_date, "2024-02-29");
    assert.equal(
      (
        await change(clampedCorrection.id, "skip", {
          version: clampedCorrection.version,
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await outstanding(corrected.series_id)).due_date,
      "2024-03-31",
    );
    const racing = await create("fixed");
    assert.equal(
      (
        await change(racing.id, "complete", {
          version: 0,
          completion_date: "2024-01-31",
        })
      ).statusCode,
      200,
    );
    const soonDeleted = await outstanding(racing.series_id);
    const [updated, undone] = await Promise.all([
      change(soonDeleted.id, "reschedule", {
        version: 0,
        due_date: soonDeleted.due_date,
      }),
      change(racing.id, "undo", { version: 1 }),
    ]);
    assert.ok([200, 404].includes(updated.statusCode), updated.body);
    if (updated.statusCode === 200)
      assert.equal(updated.json().id, soonDeleted.id);
    assert.equal(undone.statusCode, 200, undone.body);
    assert.equal((await outstanding(racing.series_id)).id, racing.id);
  } finally {
    await app.close();
  }
});

test("calendar recurrence handles leap years and interval boundaries", () => {
  assert.equal(nextDate("2023-01-31", 1, "months", 31), "2023-02-28");
  assert.equal(nextDate("2023-02-28", 1, "months", 31), "2023-03-31");
  assert.equal(nextDate("2024-01-31", 1, "months", 31), "2024-02-29");
  assert.equal(nextDate("2024-12-31", 2, "days", 31), "2025-01-02");
  assert.equal(nextDate("2024-12-31", 2, "weeks", 31), "2025-01-14");
  assert.equal(nextDate("9999-12-31", 1, "months", 31), null);
});

test("recurrence migration preserves existing one-off tasks and completion history", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-migration-"));
  const file = join(folder, "old.sqlite");
  try {
    const legacy = new Database(file);
    legacy.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE kysely_migration (name TEXT PRIMARY KEY NOT NULL, timestamp TEXT NOT NULL);
      INSERT INTO kysely_migration VALUES ('001_initial', '2024-01-01T00:00:00.000Z');
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, subject TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
      CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
      CREATE TABLE tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, due_date TEXT, created_by INTEGER NOT NULL REFERENCES users(id), updated_by INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_by INTEGER REFERENCES users(id), completed_at TEXT);
      INSERT INTO users VALUES (1, 'demo@example.invalid', 'synthetic-subject', 'Demo person');
      INSERT INTO tasks VALUES (1, 'Outstanding task', NULL, 1, 1, '2024-01-01T00:00:00.000Z', '2024-01-01T00:00:00.000Z', NULL, NULL);
      INSERT INTO tasks VALUES (2, 'Completed task', '2024-01-01', 1, 1, '2024-01-01T00:00:00.000Z', '2024-01-02T00:00:00.000Z', 1, '2024-01-02T00:00:00.000Z');
    `);
    legacy.close();
    for (let attempt = 0; attempt < 2; attempt++) {
      const { db } = await openDatabase(file);
      try {
        const rows = await db
          .selectFrom("tasks")
          .selectAll()
          .orderBy("id")
          .execute();
        assert.equal(
          (await db.selectFrom("suggestions").selectAll().execute()).length,
          6,
        );
        assert.ok(
          rows.every(
            (row) => row.responsible_by === null && row.claimed_by === null,
          ),
        );
        assert.deepEqual(
          rows.map((row) => [
            row.id,
            row.series_id,
            row.version,
            row.completion_date,
            row.completed_by,
          ]),
          [
            [1, null, 0, null, null],
            [2, null, 0, "2024-01-02", 1],
          ],
        );
      } finally {
        await db.destroy();
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a failed migration leaves the database as it was", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-migration-"));
  const file = join(folder, "old.sqlite");
  const inspect = () => {
    const database = new Database(file, { readonly: true });
    try {
      return {
        schema: database
          .prepare("SELECT name, sql FROM sqlite_master ORDER BY name")
          .all(),
        migrations: database
          .prepare("SELECT name FROM kysely_migration ORDER BY name")
          .pluck()
          .all(),
      };
    } finally {
      database.close();
    }
  };
  try {
    const { db } = await openDatabase(file);
    await db.destroy();
    // Go back to before migration 003, with a table that makes 004 fail.
    const older = new Database(file);
    older.exec(`
      DELETE FROM kysely_migration WHERE name >= '003';
      ALTER TABLE tasks DROP COLUMN responsible_by;
      ALTER TABLE tasks DROP COLUMN claimed_by;
    `);
    older.close();
    const before = inspect();
    await assert.rejects(openDatabase(file), /suggestions/);
    assert.deepEqual(inspect(), before);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test(
  "household users coordinate recurring occurrences without restricting completion",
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
      const firstCookies = {
        session: first.cookies.find((cookie) => cookie.name === "session")!
          .value,
      };
      const socket = await app.injectWS("/api/events", {
        headers: { origin, cookie: `session=${firstCookies.session}` },
      });
      const loginNotification = once(socket, "message");
      const second = await signIn(app, "second");
      assert.equal(String((await loginNotification)[0]), "tasks-changed");
      const loginSocketClosed = once(socket, "close");
      socket.terminate();
      await loginSocketClosed;
      const secondCookies = {
        session: second.cookies.find((cookie) => cookie.name === "session")!
          .value,
      };
      const users = (
        await app.inject({ url: "/api/users", cookies: firstCookies })
      ).json();
      assert.deepEqual(
        users.map((user: { name: string }) => user.name),
        ["Demo user 1", "Demo user 2"],
      );
      assert.deepEqual(Object.keys(users[0]).sort(), ["id", "name"]);
      const firstId = users[0].id;
      const secondId = users[1].id;
      const send = (
        cookies: typeof firstCookies,
        path: string,
        payload: object,
      ) =>
        app.inject({
          method: "POST",
          url: path,
          cookies,
          headers: { origin },
          payload,
        });
      const invalid = await send(firstCookies, "/api/tasks", {
        name: "Invalid responsibility",
        responsible_by: 99999,
      });
      assert.equal(invalid.statusCode, 400);
      const created = await send(firstCookies, "/api/tasks", {
        name: "Clean sink",
        due_date: "2024-01-01",
        recurrence: { mode: "after_completion", unit: "weeks", interval: 1 },
        responsible_by: secondId,
      });
      assert.equal(created.statusCode, 201, created.body);
      const task = created.json();
      assert.equal(task.responsible_by_name, "Demo user 2");
      assert.equal(task.claimed_by, null);
      const action = (
        cookies: typeof firstCookies,
        id: number,
        name: string,
        version: number,
        details: object = {},
      ) => send(cookies, `/api/tasks/${id}/${name}`, { version, ...details });
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: `/api/tasks/${task.id}/claim`,
            headers: { origin },
            payload: { version: 0 },
          })
        ).statusCode,
        401,
      );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: `/api/tasks/${task.id}/claim`,
            cookies: firstCookies,
            headers: { origin: "https://other.example" },
            payload: { version: 0 },
          })
        ).statusCode,
        403,
      );
      assert.equal(
        (
          await action(firstCookies, task.id, "responsibility", 0, {
            responsible_by: 99999,
          })
        ).statusCode,
        400,
      );
      const claim = await action(firstCookies, task.id, "claim", 0);
      assert.equal(claim.statusCode, 200);
      assert.equal(claim.json().claimed_by_name, "Demo user 1");
      assert.equal(claim.json().responsible_by, secondId);
      assert.equal(
        (await action(secondCookies, task.id, "claim", 0)).statusCode,
        409,
      );
      assert.equal(
        (await action(secondCookies, task.id, "claim", 1)).statusCode,
        409,
      );
      const takeoverSocket = await app.injectWS("/api/events", {
        headers: { origin, cookie: `session=${firstCookies.session}` },
      });
      const takeoverNotification = once(takeoverSocket, "message");
      const takeover = await action(secondCookies, task.id, "take-over", 1);
      assert.equal(takeover.statusCode, 200, takeover.body);
      assert.equal(takeover.json().claimed_by, secondId);
      assert.equal(String((await takeoverNotification)[0]), "tasks-changed");
      assert.equal(
        (await action(firstCookies, task.id, "release", 2)).json().claimed_by,
        null,
      );
      const reassign = await action(
        secondCookies,
        task.id,
        "responsibility",
        3,
        { responsible_by: firstId },
      );
      assert.equal(reassign.statusCode, 200);
      assert.equal(reassign.json().responsible_by, firstId);
      assert.equal(
        (await action(firstCookies, task.id, "claim", 4)).statusCode,
        200,
      );
      const complete = await action(secondCookies, task.id, "complete", 5, {
        completion_date: "2024-01-01",
      });
      assert.equal(complete.statusCode, 200);
      assert.equal(complete.json().completed_by, secondId);
      assert.equal(complete.json().claimed_by, null);
      const current = async () => {
        const rows = (
          await app.inject({ url: "/api/tasks", cookies: firstCookies })
        ).json() as {
          id: number;
          version: number;
          series_id: string;
          completed_at: string | null;
          skipped_at: string | null;
          responsible_by: number | null;
          claimed_by: number | null;
        }[];
        const matches = rows.filter(
          (row) =>
            row.series_id === task.series_id &&
            !row.completed_at &&
            !row.skipped_at,
        );
        assert.equal(matches.length, 1);
        return matches[0];
      };
      const successor = await current();
      assert.equal(successor.responsible_by, firstId);
      assert.equal(successor.claimed_by, null);
      assert.equal(
        (await action(secondCookies, task.id, "claim", 6)).statusCode,
        409,
      );
      assert.equal(
        (await action(secondCookies, successor.id, "claim", 0)).statusCode,
        200,
      );
      assert.equal(
        (await action(firstCookies, task.id, "undo", 6)).statusCode,
        409,
      );
      assert.equal(
        (
          await action(firstCookies, task.id, "correct", 6, {
            completion_date: "2024-01-02",
          })
        ).statusCode,
        409,
      );
      assert.equal(
        (await action(firstCookies, successor.id, "release", 1)).statusCode,
        200,
      );
      assert.equal(
        (
          await action(secondCookies, successor.id, "responsibility", 2, {
            responsible_by: null,
          })
        ).statusCode,
        200,
      );
      assert.equal(
        (await action(firstCookies, task.id, "undo", 6)).statusCode,
        409,
      );
      assert.equal(
        (await action(secondCookies, successor.id, "skip", 3)).statusCode,
        200,
      );
      assert.equal((await current()).responsible_by, null);
      assert.equal((await current()).claimed_by, null);
      const newOccurrence = await current();
      const race = await Promise.all([
        action(firstCookies, newOccurrence.id, "claim", 0),
        action(secondCookies, newOccurrence.id, "claim", 0),
      ]);
      assert.deepEqual(
        race.map((response) => response.statusCode).sort(),
        [200, 409],
      );
      assert.ok([firstId, secondId].includes((await current()).claimed_by));
      const takeoverSocketClosed = once(takeoverSocket, "close");
      takeoverSocket.terminate();
      await takeoverSocketClosed;
    } finally {
      await app.close();
    }
  },
);

test(
  "suggestion library is shared, optional, versioned and persistent",
  { timeout: 10_000 },
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "household-suggestions-"));
    const options = {
      database: join(folder, "suggestions.sqlite"),
      origin,
      testOidc: true,
      environment: "test",
    };
    let app = await createApp(options);
    try {
      assert.equal((await app.inject("/api/suggestions")).statusCode, 401);
      const first = await signIn(app, "first");
      const second = await signIn(app, "second");
      const firstCookies = {
        session: first.cookies.find((cookie) => cookie.name === "session")!
          .value,
      };
      const secondCookies = {
        session: second.cookies.find((cookie) => cookie.name === "session")!
          .value,
      };
      const list = async (cookies: typeof firstCookies) =>
        (await app.inject({ url: "/api/suggestions", cookies })).json() as {
          id: number;
          version: number;
          name: string;
          enabled: boolean;
          repeat_mode: string | null;
          repeat_unit: string | null;
          repeat_interval: number | null;
        }[];
      const send = (
        cookies: typeof firstCookies,
        path: string,
        payload: object,
      ) =>
        app.inject({
          method: "POST",
          url: path,
          cookies,
          headers: { origin },
          payload,
        });
      const starters = await list(firstCookies);
      assert.ok(starters.length >= 4);
      assert.ok(starters.every((item) => item.enabled && item.version === 0));
      assert.deepEqual(await list(secondCookies), starters);
      assert.deepEqual(
        (await app.inject({ url: "/api/tasks", cookies: firstCookies })).json(),
        [],
      );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/suggestions",
            headers: { origin },
            payload: { name: "No session" },
          })
        ).statusCode,
        401,
      );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: "/api/suggestions",
            cookies: firstCookies,
            headers: { origin: "https://other.example" },
            payload: { name: "Wrong origin" },
          })
        ).statusCode,
        403,
      );
      for (const input of [
        { name: "   " },
        {
          name: "Invalid repeat",
          recurrence: { mode: "fixed", unit: "weeks", interval: 0 },
        },
        { name: "Unexpected property", due_date: "2024-01-01" },
      ])
        assert.equal(
          (await send(firstCookies, "/api/suggestions", input)).statusCode,
          400,
        );
      const socket = await app.injectWS("/api/events", {
        headers: { origin, cookie: `session=${secondCookies.session}` },
      });
      const notice = once(socket, "message");
      const created = await send(firstCookies, "/api/suggestions", {
        name: "  Clean shower screen ",
        recurrence: { mode: "after_completion", unit: "weeks", interval: 2 },
      });
      assert.equal(created.statusCode, 201, created.body);
      assert.equal(String((await notice)[0]), "tasks-changed");
      const custom = created.json();
      assert.equal(custom.name, "Clean shower screen");
      assert.equal(custom.repeat_interval, 2);
      assert.equal(custom.enabled, true);
      assert.equal(custom.version, 0);
      assert.ok(
        (await list(secondCookies)).some((item) => item.id === custom.id),
      );
      const closed = once(socket, "close");
      socket.terminate();
      await closed;
      const starter = starters[0];
      const starterRecurrence = {
        mode: starter.repeat_mode,
        unit: starter.repeat_unit,
        interval: starter.repeat_interval,
      };
      const hide = await send(secondCookies, `/api/suggestions/${starter.id}`, {
        name: starter.name,
        recurrence: starterRecurrence,
        enabled: false,
        version: starter.version,
      });
      assert.equal(hide.statusCode, 200, hide.body);
      assert.equal(hide.json().enabled, false);
      const stale = await send(firstCookies, `/api/suggestions/${starter.id}`, {
        name: "Stale change",
        enabled: true,
        version: 0,
      });
      assert.equal(stale.statusCode, 409);
      assert.equal(
        (
          await send(firstCookies, "/api/suggestions/999999", {
            name: "Missing",
            enabled: true,
            version: 0,
          })
        ).statusCode,
        404,
      );
      const edited = await send(
        secondCookies,
        `/api/suggestions/${custom.id}`,
        { name: "Clean glass", enabled: true, version: 0 },
      );
      assert.equal(edited.statusCode, 200);
      assert.equal(edited.json().repeat_mode, null);
      assert.equal(edited.json().version, 1);
      assert.deepEqual(
        (
          await app.inject({ url: "/api/tasks", cookies: secondCookies })
        ).json(),
        [],
      );
      const beforeRestart = await list(firstCookies);
      await app.close();
      app = await createApp(options);
      assert.deepEqual(await list(secondCookies), beforeRestart);
      const enable = await send(
        firstCookies,
        `/api/suggestions/${starter.id}`,
        {
          name: starter.name,
          recurrence: starterRecurrence,
          enabled: true,
          version: 1,
        },
      );
      assert.equal(enable.statusCode, 200);
      assert.equal(enable.json().enabled, true);
      // Editing a suggestion does not mutate an already-created task.
      const added = await send(firstCookies, "/api/tasks", {
        name: edited.json().name,
      });
      assert.equal(added.statusCode, 201);
      assert.equal(
        (
          await send(secondCookies, `/api/suggestions/${custom.id}`, {
            name: "Clean window",
            enabled: false,
            version: 1,
          })
        ).statusCode,
        200,
      );
      assert.equal(
        (
          await app.inject({ url: "/api/tasks", cookies: firstCookies })
        ).json()[0].name,
        "Clean glass",
      );
    } finally {
      await app.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
);
