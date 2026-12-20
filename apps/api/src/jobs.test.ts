import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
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
const deploymentRequest = (operationId: string) => ({
  ...request,
  payload: { mode: "pre-deploy", operationId },
});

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
    const deployment = deploymentRequest(randomUUID());
    assert.equal(
      (await app.inject({ ...deployment, headers: {} })).statusCode,
      401,
    );
    for (const payload of [
      {},
      { mode: "other" },
      { mode: "pre-deploy" },
      { mode: "daily", operationId: randomUUID() },
      { mode: "pre-deploy", operationId: "../synthetic" },
      { mode: "pre-deploy", operationId: 123 },
      {
        mode: "pre-deploy",
        operationId: "00000000-0000-0000-0000-000000000000",
      },
      { mode: "pre-deploy", operationId: randomUUID(), extra: true },
    ]) {
      assert.equal((await app.inject({ ...request, payload })).statusCode, 400);
    }
    assert.equal(
      (await app.inject({ ...request, url: request.url + "?mode=pre-deploy" }))
        .statusCode,
      400,
    );
    for (const [contentType, payload] of [
      ["application/json", "null"],
      ["text/plain", JSON.stringify(deployment.payload)],
    ]) {
      const invalid = await app.inject({
        ...request,
        headers: { ...headers, "content-type": contentType },
        payload,
      });
      assert.equal(invalid.statusCode, 400);
    }
    assert.equal(calls, 0);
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
    assert.equal((await app.inject(deployment)).statusCode, 409);
    release();
    assert.equal((await ongoing).json().outcome, "created");
    assert.equal((await app.inject(request)).statusCode, 500);
  } finally {
    release();
    await app.close();
  }
});

test("pre-deployment backup captures fresh task data once per operation and shares retention", async () => {
  const folder = await mkdtemp(join(tmpdir(), "household-pre-deploy-test-"));
  const directory = join(folder, "backups");
  const key = randomBytes(32);
  const options = {
    database: join(folder, "source.sqlite"),
    origin,
    environment: "test",
    testOidc: true,
    jobs: { token, backup: { key, directory } },
  };
  let app = await createApp(options);
  try {
    let jobs = app.jobs!;
    const daily = await jobs.inject(request);
    assert.equal(daily.statusCode, 200);
    assert.equal(daily.json().outcome, "created");

    const login = await app.inject("/auth/login");
    const issuer = new URL(String(login.headers.location));
    issuer.searchParams.set("account", "first");
    const authorization = await app.inject(issuer.pathname + issuer.search);
    const callback = new URL(String(authorization.headers.location));
    const session = await app.inject({
      url: callback.pathname + callback.search,
      cookies: {
        login_attempt: login.cookies.find(
          (cookie) => cookie.name === "login_attempt",
        )!.value,
      },
    });
    const cookies = {
      session: session.cookies.find((cookie) => cookie.name === "session")!
        .value,
    };
    const addTask = async (name: string) => {
      const result = await app.inject({
        method: "POST",
        url: "/api/tasks",
        cookies,
        headers: { origin },
        payload: { name },
      });
      assert.equal(result.statusCode, 201, result.body);
    };

    const expiredName = `pre-deploy-${randomUUID()}.enc`;
    const expired = join(directory, expiredName);
    await writeFile(expired, "expired synthetic snapshot");
    await utimes(expired, new Date(2000, 0, 1), new Date(2000, 0, 1));
    await addTask("First synthetic task");
    const first = randomUUID();
    const firstRequest = deploymentRequest(first);
    const firstResult = await jobs.inject(firstRequest);
    assert.equal(firstResult.statusCode, 200);
    assert.equal(firstResult.json().outcome, "created");
    const firstFile = join(directory, `pre-deploy-${first}.enc`);
    const firstSnapshot = await readFile(firstFile);
    assert.equal((await readdir(directory)).includes(expiredName), false);

    await addTask("Second synthetic task");
    await app.close();
    app = await createApp(options);
    jobs = app.jobs!;
    const retry = await jobs.inject(deploymentRequest(first.toUpperCase()));
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.json().outcome, "already-created");
    assert.deepEqual(await readFile(firstFile), firstSnapshot);

    const second = randomUUID();
    const secondResult = await jobs.inject(deploymentRequest(second));
    assert.equal(secondResult.statusCode, 200);
    assert.equal(secondResult.json().outcome, "created");
    const files = await readdir(directory);
    assert.equal(files.filter((name) => name.startsWith("backup-")).length, 1);
    assert.equal(
      files.filter((name) => name.startsWith("pre-deploy-")).length,
      2,
    );
    for (const [id, expected] of [
      [first, ["First synthetic task"]],
      [second, ["First synthetic task", "Second synthetic task"]],
    ] as const) {
      const restoredPath = join(folder, `restored-${id}.sqlite`);
      await decryptSnapshot(
        join(directory, `pre-deploy-${id}.enc`),
        restoredPath,
        key,
      );
      const restored = new Database(restoredPath, { readonly: true });
      try {
        assert.deepEqual(
          restored.prepare("SELECT name FROM tasks ORDER BY id").pluck().all(),
          expected,
        );
      } finally {
        restored.close();
      }
    }
    firstSnapshot[firstSnapshot.length - 1] ^= 1;
    await writeFile(firstFile, firstSnapshot);
    assert.equal((await jobs.inject(firstRequest)).statusCode, 500);
    assert.deepEqual(await readFile(firstFile), firstSnapshot);
  } finally {
    await app.close();
    await rm(folder, { recursive: true, force: true });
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
  const id = randomUUID();
  for (const { args, status, valid, schedulerToken } of [
    { args: [], status: 200, valid: true, schedulerToken: token },
    { args: [], status: 409, valid: true, schedulerToken: token },
    { args: [], status: 500, valid: true, schedulerToken: token },
    {
      args: ["--pre-deploy", id],
      status: 200,
      valid: true,
      schedulerToken: token,
    },
    {
      args: ["--pre-deploy", id],
      status: 409,
      valid: true,
      schedulerToken: token,
    },
    {
      args: ["--pre-deploy"],
      status: 200,
      valid: false,
      schedulerToken: token,
    },
    {
      args: ["--pre-deploy", "../synthetic"],
      status: 200,
      valid: false,
      schedulerToken: token,
    },
    {
      args: ["--pre-deploy", id, "extra"],
      status: 200,
      valid: false,
      schedulerToken: token,
    },
    { args: ["--unknown"], status: 200, valid: false, schedulerToken: token },
    {
      args: ["--pre-deploy", id],
      status: 200,
      valid: false,
      schedulerToken: "",
    },
  ]) {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "./apps/api/node_modules/tsx/dist/loader.mjs",
        "--input-type=module",
        "-e",
        `import assert from "node:assert/strict";
        const args = JSON.parse(process.env.TEST_ARGS);
        process.argv = [process.execPath, "run-backup.js", ...args];
        globalThis.fetch = async (url, options) => {
          console.log("mock fetch called");
          assert.equal(url, "http://127.0.0.1:3001/internal/jobs/backup");
          assert.equal(options.method, "POST");
          assert.equal(options.headers.authorization, "Bearer " + process.env.SCHEDULER_TOKEN);
          assert.ok(options.signal instanceof AbortSignal);
          if (args.length) {
            assert.equal(options.headers["content-type"], "application/json");
            assert.deepEqual(JSON.parse(options.body), { mode: "pre-deploy", operationId: args[1] });
          } else {
            assert.equal(options.body, undefined);
          }
          return new Response("", { status: Number(process.env.TEST_HTTP_STATUS) });
        };
        await import("./apps/api/src/run-backup.ts");`,
      ],
      {
        env: {
          ...process.env,
          SCHEDULER_TOKEN: schedulerToken,
          TEST_HTTP_STATUS: String(status),
          TEST_ARGS: JSON.stringify(args),
        },
        encoding: "utf8",
      },
    );
    assert.equal(child.status, valid && status === 200 ? 0 : 1);
    assert.equal(child.stdout.includes("mock fetch called"), valid);
    assert.equal((child.stdout + child.stderr).includes(token), false);
    assert.equal((child.stdout + child.stderr).includes(id), false);
    if (valid && status !== 200)
      assert.match(child.stderr, new RegExp(`HTTP ${status}`));
  }
});
