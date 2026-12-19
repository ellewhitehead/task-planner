import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { createApp } from "./app.js";
import { createJobApp } from "./jobs.js";
import { decryptSnapshot, parseBackupKey } from "./backup.js";

const origin = "http://localhost:3000";
const token = "test-only-scheduler-token";
const headers = { authorization: `Bearer ${token}` };
const request = {
  method: "POST" as const,
  url: "/internal/jobs/backup",
  headers,
};

test("job listener authenticates, rejects overlaps and reports completion and failure", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const app = createJobApp({
    token,
    logging: false,
    async backup() {
      calls++;
      if (calls === 2) throw new Error("synthetic failure");
      await gate;
      return "created";
    },
  });
  try {
    assert.equal(
      (await app.inject({ ...request, headers: {} })).statusCode,
      401,
    );
    assert.equal(
      (
        await app.inject({
          ...request,
          headers: { authorization: "Bearer wrong" },
        })
      ).statusCode,
      401,
    );
    const ongoing = app.inject(request);
    // inject() dispatches asynchronously; wait for the first authenticated job to start.
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 1000;
      const timer = setInterval(() => {
        if (calls > 0) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() > deadline) {
          clearInterval(timer);
          reject(new Error("Job did not start"));
        }
      }, 5);
    });
    assert.equal((await app.inject(request)).statusCode, 409);
    release();
    assert.equal((await ongoing).json().outcome, "created");
    assert.equal((await app.inject(request)).statusCode, 500);
  } finally {
    release();
    await app.close();
  }
});

test("separate listener snapshots SQLite consistently, encrypts and restores, and daily backup is idempotent", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-backup-test-"));
  const directory = join(folder, "backups");
  const key = randomBytes(32);
  assert.deepEqual(parseBackupKey(key.toString("base64")), key);
  assert.throws(() => parseBackupKey("placeholder"));
  const database = join(folder, "source.sqlite");

  // Seed an existing database prior to application migrations.
  const original = new Database(database);
  original.exec(
    "CREATE TABLE legacy (message TEXT); INSERT INTO legacy VALUES ('synthetic backup marker')",
  );
  original.close();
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
    database,
    origin,
    environment: "test",
    testOidc: true,
    webRoot,
    jobs: { token, backup: { key, directory } },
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
    assert.equal((await app.inject(request)).statusCode, 404);
    const jobs = app.jobs!;
    assert.equal((await jobs.inject("/api/tasks")).statusCode, 401);
    assert.equal(
      (await jobs.inject({ url: "/api/tasks", headers })).statusCode,
      404,
    );
    const migrationFile = (await readdir(directory)).find((name) =>
      name.startsWith("migration-"),
    );
    assert.ok(migrationFile, "existing database backed up before migration");
    const preMigration = join(folder, "pre-migration.sqlite");
    await decryptSnapshot(join(directory, migrationFile), preMigration, key);
    const previous = new Database(preMigration, { readonly: true });
    assert.equal(
      previous.prepare("SELECT message FROM legacy").pluck().get(),
      "synthetic backup marker",
    );
    assert.equal(
      previous
        .prepare("SELECT COUNT(*) FROM sqlite_master WHERE name = 'tasks'")
        .pluck()
        .get(),
      0,
    );
    previous.close();

    await writeFile(
      join(directory, "backup-2000-01-01.enc"),
      "expired synthetic backup",
    );
    await utimes(
      join(directory, "backup-2000-01-01.enc"),
      new Date(2000, 0, 1),
      new Date(2000, 0, 1),
    );
    assert.equal((await jobs.inject(request)).json().outcome, "created");
    assert.equal(
      (await jobs.inject(request)).json().outcome,
      "already-created",
    );
    const files = await readdir(directory);
    assert.equal(files.includes("backup-2000-01-01.enc"), false);
    const snapshots = files.filter((name) => name.startsWith("backup-"));
    assert.equal(snapshots.length, 1);
    const encrypted = join(directory, snapshots[0]);
    assert.equal(
      (await readFile(encrypted)).includes(
        Buffer.from("synthetic backup marker"),
      ),
      false,
    );
    const restoredPath = join(folder, "restored.sqlite");
    await decryptSnapshot(encrypted, restoredPath, key);
    const restored = new Database(restoredPath, { readonly: true });
    assert.equal(restored.pragma("integrity_check", { simple: true }), "ok");
    assert.equal(
      restored.prepare("SELECT message FROM legacy").pluck().get(),
      "synthetic backup marker",
    );
    assert.equal(
      restored.prepare("SELECT COUNT(*) FROM tasks").pluck().get(),
      0,
    );
    restored.close();
    await assert.rejects(decryptSnapshot(encrypted, restoredPath, key));
    const badKeyPath = join(folder, "bad-key.sqlite");
    await assert.rejects(
      decryptSnapshot(encrypted, badKeyPath, randomBytes(32)),
    );
    assert.equal((await readdir(folder)).includes("bad-key.sqlite"), false);

    // A same-day retry must not acknowledge a damaged snapshot as successful.
    const corrupted = await readFile(encrypted);
    corrupted[corrupted.length - 1] ^= 1;
    await writeFile(encrypted, corrupted);
    assert.equal((await jobs.inject(request)).statusCode, 500);
    assert.deepEqual(await readFile(encrypted), corrupted);
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
  }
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

test("real Google mode refuses the fixed synthetic backup credentials before startup", () => {
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      "./apps/api/node_modules/tsx/dist/loader.mjs",
      "apps/api/src/main.ts",
    ],
    {
      env: {
        ...process.env,
        NODE_ENV: "development",
        TEST_OIDC: "0",
        BACKUP_DIRECTORY: "/tmp",
        BACKUP_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        SCHEDULER_TOKEN: "local-demo-scheduler-token",
      },
      encoding: "utf8",
    },
  );
  assert.equal(child.status, 1);
  assert.match(
    child.stderr,
    /Real Google sign-in requires a distinct scheduler token and backup key/,
  );
});

test("one-shot trigger uses container loopback and an environment token, and fails on HTTP errors", () => {
  for (const status of [200, 409, 500]) {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "./apps/api/node_modules/tsx/dist/loader.mjs",
        "--input-type=module",
        "-e",
        `import assert from "node:assert/strict";
        globalThis.fetch = async (url, options) => {
          assert.equal(url, "http://127.0.0.1:3001/internal/jobs/backup");
          assert.equal(options.method, "POST");
          assert.equal(options.headers.authorization, "Bearer " + process.env.SCHEDULER_TOKEN);
          assert.ok(options.signal instanceof AbortSignal);
          return new Response("", { status: Number(process.env.TEST_HTTP_STATUS) });
        };
        await import("./apps/api/src/run-backup.ts");`,
      ],
      {
        env: {
          ...process.env,
          SCHEDULER_TOKEN: token,
          TEST_HTTP_STATUS: String(status),
        },
        encoding: "utf8",
      },
    );
    assert.equal(child.status, status === 200 ? 0 : 1);
    assert.equal((child.stdout + child.stderr).includes(token), false);
    if (status !== 200)
      assert.match(child.stderr, new RegExp(`HTTP ${status}`));
  }
});
