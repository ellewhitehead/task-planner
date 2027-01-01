import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { openDatabase } from "./db.js";
import { acceptableName, nameFromEmail } from "./names.js";
import { nextDate } from "./recurrence.js";
import { createApp } from "./app.js";
import contract from "../../../packages/shared/openapi.json" with { type: "json" };

const origin = "http://localhost:5173";

type App = Awaited<ReturnType<typeof createApp>>;

/** Signs in through the local stand-in for Cloudflare Access. */
async function signIn(app: App, account: string) {
  const response = await app.inject(`/test-access/login?account=${account}`);
  assert.equal(response.statusCode, 302, response.body);
  const cookie = response.cookies.find(
    ({ name }) => name === "CF_Authorization",
  )!;
  return { CF_Authorization: cookie.value };
}

test("sign-in, protected task workflow, completion and restart persistence", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-test-"));
  const options = {
    database: join(folder, "test.sqlite"),
    origin,
    testAccess: true,
    environment: "test",
  };
  let app = await createApp(options);
  try {
    assert.equal((await app.inject("/api/tasks")).statusCode, 401);
    const chooser = await app.inject("/test-access/login");
    assert.equal(chooser.statusCode, 200);
    assert.match(chooser.body, /Demo user 2/);
    let cookies = await signIn(app, "first");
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
    // The stand-in signs with a new key each time it starts.
    assert.equal(
      (await app.inject({ url: "/api/tasks", cookies })).statusCode,
      401,
    );
    cookies = await signIn(app, "first");
    const listed = await app.inject({ url: "/api/tasks", cookies });
    assert.equal(listed.statusCode, 200);
    assert.deepEqual(listed.json(), [complete.json()]);
    const signedOut = await app.inject({
      url: "/cdn-cgi/access/logout",
      cookies,
    });
    assert.equal(signedOut.headers.location, "/");
    const cleared = signedOut.cookies.find(
      ({ name }) => name === "CF_Authorization",
    )!;
    assert.equal(cleared.value, "");
    assert.equal(cleared.maxAge, 0);
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test("test sign-in cannot be enabled in production", async () => {
  await assert.rejects(
    createApp({
      database: ":memory:",
      origin,
      testAccess: true,
      environment: "production",
    }),
  );
});

test("production prohibits an HTTP public URL", async () => {
  await assert.rejects(
    createApp({
      database: ":memory:",
      origin,
      testAccess: false,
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
  await writeFile(join(webRoot, "assets", "manifest.webmanifest"), "{}");
  await writeFile(join(webRoot, "private.txt"), "synthetic private marker");
  await writeFile(
    join(webRoot, "assets", ".hidden"),
    "synthetic hidden marker",
  );
  const app = await createApp({
    database: ":memory:",
    origin,
    environment: "test",
    testAccess: true,
    webRoot,
  });
  try {
    // Access asks people to sign in before the page loads.
    const redirected = await app.inject("/");
    assert.equal(redirected.statusCode, 302);
    assert.equal(redirected.headers.location, "/test-access/login");
    const cookies = await signIn(app, "first");
    const frontend = await app.inject({ url: "/", cookies });
    assert.equal(frontend.statusCode, 200);
    assert.match(frontend.body, /Packaged frontend/);
    assert.equal(frontend.headers["cache-control"], "no-store");
    const asset = await app.inject("/assets/app.js");
    assert.equal(asset.statusCode, 200);
    assert.match(asset.headers["content-type"] ?? "", /javascript/);
    assert.equal(asset.body, "console.log('synthetic');");
    const manifest = await app.inject("/assets/manifest.webmanifest");
    assert.equal(manifest.statusCode, 200);
    assert.match(
      manifest.headers["content-type"] ?? "",
      /^application\/manifest\+json/,
    );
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
    testAccess: true,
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
    const cookies = await signIn(app, "first");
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
      testAccess: true,
      environment: "test",
    });
    try {
      const firstCookies = await signIn(app, "first");
      const secondCookies = await signIn(app, "second");
      const firstToken = firstCookies.CF_Authorization;
      const secondToken = secondCookies.CF_Authorization;
      const firstUser = (
        await app.inject({ url: "/api/me", cookies: firstCookies })
      ).json();
      const secondUser = (
        await app.inject({ url: "/api/me", cookies: secondCookies })
      ).json();
      assert.notEqual(firstUser.id, secondUser.id);
      await assert.rejects(
        app.injectWS("/api/events", { headers: { origin } }),
      );
      await assert.rejects(
        app.injectWS("/api/events", {
          headers: {
            origin: "https://other.example",
            cookie: `CF_Authorization=${firstToken}`,
          },
        }),
      );
      const firstSocket = await app.injectWS("/api/events", {
        headers: { origin, cookie: `CF_Authorization=${firstToken}` },
      });
      const secondSocket = await app.injectWS("/api/events", {
        headers: { origin, cookie: `CF_Authorization=${secondToken}` },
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
      assert.equal(completed.json().completed_by_name, "second");
      assert.deepEqual(
        (await app.inject({ url: "/api/tasks", cookies: firstCookies })).json(),
        [completed.json()],
      );
      const closed = once(secondSocket, "close");
      secondSocket.terminate();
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
    testAccess: true,
    environment: "test",
  });
  try {
    const cookies = await signIn(app, "first");
    const secondCookies = await signIn(app, "second");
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
          7,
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
      testAccess: true,
      environment: "test",
    });
    try {
      const firstCookies = await signIn(app, "first");
      const socket = await app.injectWS("/api/events", {
        headers: {
          origin,
          cookie: `CF_Authorization=${firstCookies.CF_Authorization}`,
        },
      });
      const loginNotification = once(socket, "message");
      const secondCookies = await signIn(app, "second");
      // The first request creates the user.
      await app.inject({ url: "/api/me", cookies: secondCookies });
      assert.equal(String((await loginNotification)[0]), "tasks-changed");
      const loginSocketClosed = once(socket, "close");
      socket.terminate();
      await loginSocketClosed;
      const users = (
        await app.inject({ url: "/api/users", cookies: firstCookies })
      ).json();
      assert.deepEqual(
        users.map((user: { name: string }) => user.name),
        ["demo", "second"],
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
      assert.equal(task.responsible_by_name, "second");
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
      assert.equal(claim.json().claimed_by_name, "demo");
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
        headers: {
          origin,
          cookie: `CF_Authorization=${firstCookies.CF_Authorization}`,
        },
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
      testAccess: true,
      environment: "test",
    };
    let app = await createApp(options);
    try {
      assert.equal((await app.inject("/api/suggestions")).statusCode, 401);
      let firstCookies = await signIn(app, "first");
      let secondCookies = await signIn(app, "second");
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
            payload: { name: "Not signed in" },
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
        headers: {
          origin,
          cookie: `CF_Authorization=${secondCookies.CF_Authorization}`,
        },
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
      firstCookies = await signIn(app, "first");
      secondCookies = await signIn(app, "second");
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

/** Starts an app with one person signed in. */
async function startSignedIn(database = ":memory:", lines: string[] = []) {
  const app = await createApp({
    database,
    origin,
    testAccess: true,
    environment: "test",
    logStream: { write: (line) => lines.push(line) },
  });
  const cookies = await signIn(app, "first");
  const post = (url: string, payload: object) =>
    app.inject({ method: "POST", url, cookies, headers: { origin }, payload });
  return { app, cookies, post };
}

const unusableNames = {
  blank: " \t ",
  "starts with NUL": "\0Clean",
  "contains NUL": "Clean\0windows",
  escape: "Clean\u001b[31m",
  "C1 control": "Clean\u0085windows",
  "line break": "Clean\nwindows",
  "line separator": "Clean\u2028windows",
  "paragraph separator": "Clean\u2029windows",
  "bidirectional override": "Clean\u202Eswodniw",
  "bidirectional isolate": "Clean\u2066windows",
  "lone surrogate": "Clean \ud83d",
  "zero-width characters": "\u200b\u200d\u2060",
  "variation selector": "\ufe0f",
  "Hangul filler": "\u3164",
  "blank Braille": "\u2800",
};
const usableNames = [
  "Zoë O’Connor-Łuczak",
  "Zoe\u0308",
  "李小龙",
  "محمد",
  "שרה",
  // Persian and Hindi use joiners within words.
  "می\u200cخواهم",
  "क्\u200dष",
  "Clean 🧹",
  // A family, a heart, a keycap, a skin tone, and the flag of Wales.
  "👩\u200d👩\u200d👧",
  "❤\ufe0f",
  "1\ufe0f\u20e3",
  "👍🏽",
  "🏴\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}",
];

test("names need a visible character and nothing hidden or disruptive", async () => {
  const { app, post } = await startSignedIn();
  try {
    const suggestion = await post("/api/suggestions", { name: "Original" });
    const saves = [
      (name: string) => post("/api/me", { name }),
      (name: string) => post("/api/tasks", { name }),
      (name: string) => post("/api/suggestions", { name }),
    ];
    for (const save of [
      ...saves,
      (name: string) =>
        post(`/api/suggestions/${suggestion.json().id}`, {
          name,
          enabled: true,
          version: 0,
        }),
    ])
      for (const [reason, name] of Object.entries(unusableNames)) {
        const response = await save(name);
        assert.equal(response.statusCode, 400, `${reason}: ${response.body}`);
        assert.equal(response.json().code, "invalid_name", reason);
      }
    for (const save of saves)
      for (const name of usableNames) {
        const response = await save(` ${name} `);
        assert.ok(response.statusCode < 300, `${name}: ${response.body}`);
        assert.equal(response.json().name, name);
      }
  } finally {
    await app.close();
  }
});

test("a name taken from an email address is always acceptable", () => {
  assert.equal(nameFromEmail("pat.example@example.test"), "pat.example");
  assert.equal(nameFromEmail("zoë\u202e\0@example.test"), "zoë");
  assert.equal(nameFromEmail("@example.test"), "Household user");
  for (const local of [
    ...Object.values(unusableNames),
    ...usableNames,
    "",
    // Only the part that fits counts.
    `${"\u200b".repeat(80)}pat`,
    `${"x".repeat(79)} y`,
    "🧹".repeat(100),
  ]) {
    const name = nameFromEmail(`${local}@example.test`);
    assert.equal(acceptableName(name), name, JSON.stringify(local));
    assert.ok([...name].length <= 80);
  }
});

test("an unexpected failure is logged but not explained to the client", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-test-"));
  const database = join(folder, "test.sqlite");
  const lines: string[] = [];
  const { app, post } = await startSignedIn(database, lines);
  try {
    const other = new Database(database);
    other.exec(
      "create trigger broken before insert on tasks begin select raise(abort, 'internal detail'); end",
    );
    other.close();
    const response = await post("/api/tasks", { name: "Check batteries" });
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.json(), { error: "Something went wrong" });
    const entry = lines
      .map((line) => JSON.parse(line))
      .find(({ level }) => level === 50);
    assert.match(entry.err.message, /internal detail/);
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test("every change rejects invalid input as the contract says", async () => {
  const { app, post } = await startSignedIn();
  try {
    for (const [path, methods] of Object.entries(contract.paths)) {
      if (!("post" in methods)) continue;
      const response = await post(path.replace("{id}", "1"), { version: -1 });
      assert.equal(response.statusCode, 400, path);
      assert.deepEqual(Object.keys(response.json()), ["error"], path);
      assert.ok("400" in methods.post.responses, `${path} documents 400`);
    }
  } finally {
    await app.close();
  }
});

test("a changed next occurrence has its own error, unlike a stale request", async () => {
  const { app, cookies, post } = await startSignedIn();
  try {
    const { id: person } = (
      await app.inject({ url: "/api/me", cookies })
    ).json();
    const blockers: Record<string, object> = {
      claim: {},
      reschedule: { due_date: "2024-06-01" },
      responsibility: { responsible_by: person },
      complete: { completion_date: "2024-01-09" },
      skip: {},
    };
    for (const [blocker, details] of Object.entries(blockers)) {
      const { id, series_id } = (
        await post("/api/tasks", {
          name: `Blocked by ${blocker}`,
          due_date: "2024-01-01",
          recurrence: { mode: "after_completion", unit: "weeks", interval: 1 },
        })
      ).json();
      await post(`/api/tasks/${id}/complete`, {
        version: 0,
        completion_date: "2024-01-01",
      });
      const next = (await app.inject({ url: "/api/tasks", cookies }))
        .json()
        .find(
          (task: { id: number; series_id: string }) =>
            task.series_id === series_id && task.id !== id,
        );
      const blocked = await post(`/api/tasks/${next.id}/${blocker}`, {
        version: 0,
        ...details,
      });
      assert.equal(blocked.statusCode, 200, blocked.body);
      const undo = await post(`/api/tasks/${id}/undo`, { version: 1 });
      const correct = await post(`/api/tasks/${id}/correct`, {
        version: 1,
        completion_date: "2024-01-02",
      });
      for (const response of [undo, correct]) {
        assert.equal(response.statusCode, 409, blocker);
        assert.equal(response.json().code, "next_occurrence_changed", blocker);
      }
      const stale = await post(`/api/tasks/${id}/undo`, { version: 0 });
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.json().code, undefined);
    }
  } finally {
    await app.close();
  }
});

test("repeating a completion doesn't notify anyone again", async () => {
  const { app, cookies, post } = await startSignedIn();
  try {
    const { id } = (await post("/api/tasks", { name: "Batteries" })).json();
    const socket = await app.injectWS("/api/events", {
      headers: {
        origin,
        cookie: `CF_Authorization=${cookies.CF_Authorization}`,
      },
    });
    const messages: string[] = [];
    socket.on("message", (data) => messages.push(String(data)));
    const complete = () =>
      post(`/api/tasks/${id}/complete`, {
        version: 0,
        completion_date: "2024-01-02",
      });
    const first = await complete();
    const repeated = await complete();
    assert.equal(repeated.statusCode, 200);
    assert.deepEqual(repeated.json(), first.json());
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(messages, ["tasks-changed"]);
    socket.terminate();
  } finally {
    await app.close();
  }
});

test(
  "the development script stops both servers however it ends",
  { timeout: 60_000 },
  async () => {
    // Runs the real script with stand-ins for the API and Vite.
    const folder = await mkdtemp(join(tmpdir(), "household-dev-test-"));
    const api = join(folder, "apps/api");
    const vite = join(folder, "apps/web/node_modules/vite/bin");
    const server = (name: string) =>
      `process.getBuiltinModule("node:fs").writeFileSync("${name}.pid", String(process.pid));
      process.once("SIGUSR2", () => process.exit(3));
      setInterval(() => {}, 1000);`;
    const running = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      for (const path of [
        join(folder, "scripts"),
        join(folder, "packages/shared"),
        join(api, "src"),
        join(api, "node_modules/tsx/dist"),
        vite,
      ])
        await mkdir(path, { recursive: true });
      await copyFile("scripts/dev.sh", join(folder, "scripts/dev.sh"));
      await writeFile(join(api, "node_modules/tsx/dist/loader.mjs"), "");
      await writeFile(join(api, "src/main.ts"), server("api"));
      await writeFile(join(vite, "vite.js"), server("web"));

      type Pids = { script: number; web: number };
      const endings: [string, number, (pids: Pids) => void][] = [
        ["TERM", 143, ({ script }) => process.kill(script, "SIGTERM")],
        ["QUIT", 131, ({ script }) => process.kill(script, "SIGQUIT")],
        // Ctrl+C reaches every process in the group.
        ["Ctrl+C", 130, ({ script }) => process.kill(-script, "SIGINT")],
        ["Vite exits", 3, ({ web }) => process.kill(web, "SIGUSR2")],
      ];
      for (const [name, expected, end] of endings) {
        const child = spawn("sh", [join(folder, "scripts/dev.sh")], {
          detached: true,
          stdio: "ignore",
        });
        const script = child.pid!;
        const exited = once(child, "exit");
        try {
          const started = async (file: string) => {
            for (let attempt = 0; attempt < 200; attempt++) {
              const pid = Number(
                await readFile(join(folder, file), "utf8").catch(() => ""),
              );
              if (pid) return pid;
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            throw new Error(`${file} never appeared`);
          };
          const web = await started("web.pid");
          const apiPid = await started("api.pid");
          end({ script, web });
          const result = await Promise.race([
            exited,
            new Promise<string>((resolve) =>
              setTimeout(() => resolve("still running"), 10_000).unref(),
            ),
          ]);
          assert.deepEqual(result, [expected, null], name);
          assert.deepEqual([running(web), running(apiPid)], [false, false]);
        } finally {
          try {
            process.kill(-script, "SIGKILL");
          } catch {
            // Nothing is left in the group.
          }
          await rm(join(folder, "web.pid"), { force: true });
          await rm(join(folder, "api.pid"), { force: true });
        }
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);

test(
  "bulk suggestion import checks authentication, validates atomically and skips duplicates",
  { timeout: 10_000 },
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "household-import-"));
    const database = join(folder, "test.sqlite");
    const { app, cookies, post } = await startSignedIn(database);
    try {
      const path = "/api/suggestions/import";
      const input = { suggestions: [{ name: "Inspect shelves" }] };
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: path,
            headers: { origin },
            payload: input,
          })
        ).statusCode,
        401,
      );
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: path,
            cookies,
            headers: { origin: "https://other.example" },
            payload: input,
          })
        ).statusCode,
        403,
      );
      const list = async (session = cookies) =>
        (
          await app.inject({ url: "/api/suggestions", cookies: session })
        ).json();
      const initial = await list();
      assert.ok(
        initial.some(
          (row: { name: string; repeat_mode: string | null }) =>
            row.name === "Check and sort medicine cupboard" &&
            row.repeat_mode === null,
        ),
      );
      for (const invalid of [
        { name: "   " },
        { name: "Invisible\u202e" },
        {
          name: "Bad recurrence",
          recurrence: { mode: "fixed", unit: "weeks", interval: 0 },
        },
        { name: "Bad property", enabled: false },
      ]) {
        const response = await post(path, {
          suggestions: [{ name: "First valid" }, invalid],
        });
        assert.equal(response.statusCode, 400, response.body);
        assert.deepEqual(await list(), initial);
      }
      for (const suggestions of [
        [],
        Array.from({ length: 501 }, () => ({ name: "Too many" })),
      ]) {
        assert.equal((await post(path, { suggestions })).statusCode, 400);
      }
      const hidden = await post("/api/suggestions", { name: "Hidden entry" });
      assert.equal(hidden.statusCode, 201);
      assert.equal(
        (
          await post(`/api/suggestions/${hidden.json().id}`, {
            name: "Hidden entry",
            version: 0,
            enabled: false,
          })
        ).statusCode,
        200,
      );
      const secondCookies = await signIn(app, "second");
      const socket = await app.injectWS("/api/events", {
        headers: {
          origin,
          cookie: `CF_Authorization=${secondCookies.CF_Authorization}`,
        },
      });
      try {
        const notice = once(socket, "message");
        const suggestions = [
          { name: "  CHECK AND SORT MEDICINE CUPBOARD " },
          { name: " hidden entry " },
          {
            name: "Inspect shelves",
            recurrence: {
              mode: "after_completion",
              unit: "months",
              interval: 2,
            },
          },
          { name: " Inspect SHELVES " },
          { name: "Dust cabinet" },
        ];
        const imported = await post(path, { suggestions });
        assert.equal(imported.statusCode, 200, imported.body);
        const { created, skipped } = imported.json();
        assert.equal(skipped, 3);
        assert.deepEqual(
          created.map(
            (row: { name: string; repeat_interval: number | null }) => [
              row.name,
              row.repeat_interval,
            ],
          ),
          [
            ["Inspect shelves", 2],
            ["Dust cabinet", null],
          ],
        );
        assert.equal(String((await notice)[0]), "tasks-changed");
        assert.deepEqual(await list(secondCookies), await list());
        const retry = await post(path, { suggestions });
        assert.deepEqual(retry.json(), { created: [], skipped: 5 });
        const concurrent = await Promise.all([
          post(path, { suggestions: [{ name: "Clean basket" }] }),
          post(path, { suggestions: [{ name: " CLEAN BASKET " }] }),
        ]);
        assert.ok(concurrent.every((response) => response.statusCode === 200));
        assert.equal(
          concurrent.reduce(
            (total, response) => total + response.json().created.length,
            0,
          ),
          1,
        );
        assert.equal(
          concurrent.reduce(
            (total, response) => total + response.json().skipped,
            0,
          ),
          1,
        );
        assert.deepEqual(
          (await app.inject({ url: "/api/tasks", cookies })).json(),
          [],
        );
        const db = new Database(database, { readonly: true });
        try {
          const audit = db
            .prepare(
              "SELECT name, created_by, updated_by, created_at, updated_at FROM suggestions WHERE name IN ('Inspect shelves', 'Dust cabinet') ORDER BY name",
            )
            .all() as {
            created_by: number;
            updated_by: number;
            created_at: string;
            updated_at: string;
          }[];
          const user = (await app.inject({ url: "/api/me", cookies })).json();
          assert.equal(audit.length, 2);
          assert.ok(
            audit.every(
              (row) =>
                row.created_by === user.id &&
                row.updated_by === user.id &&
                row.created_at === row.updated_at,
            ),
          );
        } finally {
          db.close();
        }
      } finally {
        const closed = once(socket, "close");
        socket.terminate();
        await closed;
      }
    } finally {
      await app.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
);

test("bulk import accepts 500 distinct suggestions", async () => {
  const { app, post } = await startSignedIn();
  try {
    const suggestions = Array.from({ length: 500 }, (_, index) => ({
      name: `Synthetic maintenance ${index + 1}`,
      recurrence: { mode: "fixed", interval: 365, unit: "days" },
    }));
    const response = await post("/api/suggestions/import", { suggestions });
    assert.equal(response.statusCode, 200, response.body);
    const result = response.json();
    assert.equal(result.skipped, 0);
    assert.equal(result.created.length, 500);
    assert.deepEqual(
      result.created.map((row: { name: string }) => row.name),
      suggestions.map((row) => row.name),
    );
  } finally {
    await app.close();
  }
});

test("bulk add suggestions validates selection and creates only outstanding missing tasks", async () => {
  const { app, cookies, post } = await startSignedIn();
  const endpoint = "/api/tasks/from-suggestions";
  const date = "2026-02-28";
  try {
    const one = (
      await post("/api/suggestions", { name: "Inspect cupboard" })
    ).json();
    const repeating = (
      await post("/api/suggestions", {
        name: "Check shelf",
        recurrence: { mode: "fixed", unit: "months", interval: 1 },
      })
    ).json();
    const duplicate = (
      await post("/api/suggestions", { name: "CHECK SHELF" })
    ).json();
    const select = (items: { id: number; version: number }[]) => ({
      suggestions: items.map(({ id, version }) => ({ id, version })),
      first_due_date: date,
    });
    const input = select([one, repeating, duplicate]);
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers: { origin },
          payload: input,
        })
      ).statusCode,
      401,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          cookies,
          headers: { origin: "https://other.example" },
          payload: input,
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (await post(endpoint, { ...input, first_due_date: "2026-02-30" }))
        .statusCode,
      400,
    );
    for (const invalid of [
      select([one, { id: 99999, version: 0 }]),
      select([one, { id: repeating.id, version: 1 }]),
    ]) {
      assert.equal((await post(endpoint, invalid)).statusCode, 409);
    }
    assert.deepEqual(
      (await app.inject({ url: "/api/tasks", cookies })).json(),
      [],
    );
    const second = await signIn(app, "second");
    const socket = await app.injectWS("/api/events", {
      headers: {
        origin,
        cookie: `CF_Authorization=${second.CF_Authorization}`,
      },
    });
    try {
      const notice = once(socket, "message");
      const result = await post(endpoint, input);
      assert.equal(result.statusCode, 200, result.body);
      const { created, skipped } = result.json();
      assert.equal(String((await notice)[0]), "tasks-changed");
      assert.equal(skipped, 1);
      assert.equal(created.length, 2);
      const recurring = created.find(
        (task: { name: string }) => task.name === "Check shelf",
      );
      const task = created.find(
        (task: { name: string }) => task.name === "Inspect cupboard",
      );
      assert.equal(recurring.due_date, date);
      assert.equal(recurring.repeat_interval, 1);
      assert.equal(task.due_date, null);
      assert.ok(
        created.every(
          (row: { responsible_by: number | null }) =>
            row.responsible_by === null,
        ),
      );
      const retry = await app.inject({
        method: "POST",
        url: endpoint,
        cookies: second,
        headers: { origin },
        payload: input,
      });
      assert.deepEqual(retry.json(), { created: [], skipped: 3 });
      assert.equal(
        (
          await post(`/api/tasks/${task.id}/complete`, {
            version: task.version,
            completion_date: date,
          })
        ).statusCode,
        200,
      );
      const results = await Promise.all([
        post(endpoint, select([one])),
        app.inject({
          method: "POST",
          url: endpoint,
          cookies: second,
          headers: { origin },
          payload: select([one]),
        }),
      ]);
      assert.ok(results.every((response) => response.statusCode === 200));
      assert.equal(
        results.reduce((n, response) => n + response.json().created.length, 0),
        1,
      );
      assert.equal(
        results.reduce((n, response) => n + response.json().skipped, 0),
        1,
      );
      await post(`/api/suggestions/${one.id}`, {
        name: one.name,
        enabled: false,
        version: one.version,
      });
      assert.equal((await post(endpoint, select([one]))).statusCode, 409);
    } finally {
      socket.terminate();
    }
  } finally {
    await app.close();
  }
});

test("bulk add supports 500 tasks and persists their audit and schedule", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-bulk-add-"));
  const database = join(folder, "test.sqlite");
  const { app, cookies, post } = await startSignedIn(database);
  try {
    const imported = await post("/api/suggestions/import", {
      suggestions: Array.from({ length: 500 }, (_, index) => ({
        name: `Bulk task ${index + 1}`,
        recurrence: { mode: "fixed", interval: 1, unit: "months" },
      })),
    });
    assert.equal(imported.statusCode, 200, imported.body);
    const selected = imported
      .json()
      .created.map(({ id, version }: { id: number; version: number }) => ({
        id,
        version,
      }));
    const endpoint = "/api/tasks/from-suggestions";
    const due = "2026-01-31";
    assert.equal(
      (
        await post(endpoint, {
          suggestions: [...selected, selected[0]],
          first_due_date: due,
        })
      ).statusCode,
      400,
    );
    const added = await post(endpoint, {
      suggestions: selected,
      first_due_date: due,
    });
    assert.equal(added.statusCode, 200, added.body);
    assert.equal(added.json().created.length, 500);
    assert.equal(added.json().skipped, 0);
    const user = (await app.inject({ url: "/api/me", cookies })).json();
    const db = new Database(database, { readonly: true });
    try {
      const audit = db
        .prepare(
          "SELECT created_by, updated_by, created_at, updated_at, due_date, scheduled_date, anchor_day, series_id FROM tasks",
        )
        .all() as {
        created_by: number;
        updated_by: number;
        created_at: string;
        updated_at: string;
        due_date: string;
        scheduled_date: string;
        anchor_day: number;
        series_id: string;
      }[];
      assert.equal(audit.length, 500);
      assert.equal(new Set(audit.map((row) => row.series_id)).size, 500);
      assert.ok(
        audit.every(
          (row) =>
            row.created_by === user.id &&
            row.updated_by === user.id &&
            row.created_at === row.updated_at &&
            row.due_date === due &&
            row.scheduled_date === due &&
            row.anchor_day === 31,
        ),
      );
    } finally {
      db.close();
    }
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  }
});
