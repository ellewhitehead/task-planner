import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  customFetch,
  errors,
  exportJWK,
  generateKeyPair,
  SignJWT,
  UnsecuredJWT,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { createAccessVerifier } from "./access.js";
import { createApp } from "./app.js";

const origin = "https://tasks.example.test";
const teamDomain = "team.example.test";
const audience = "synthetic-audience";
const email = "Pat.Example@example.test";
const signing = await generateKeyPair("RS256");
const other = await generateKeyPair("RS256");
const jwks = {
  keys: [
    { ...(await exportJWK(signing.publicKey)), kid: "current", alg: "RS256" },
  ],
};
const now = () => Math.floor(Date.now() / 1000);

function sign(
  claims: JWTPayload = {},
  { key = signing.privateKey, kid = "current" } = {},
) {
  const payload: JWTPayload = {
    iss: `https://${teamDomain}`,
    aud: [audience],
    iat: now(),
    exp: now() + 3600,
    email,
    ...claims,
  };
  // Leave out claims set to undefined.
  return new SignJWT(JSON.parse(JSON.stringify(payload)))
    .setProtectedHeader({ alg: "RS256", kid })
    .sign(key);
}

function startApp(keys: JWTVerifyGetKey = createLocalJWKSet(jwks)) {
  const lines: string[] = [];
  return createApp({
    database: ":memory:",
    origin,
    environment: "test",
    testAccess: false,
    access: { teamDomain, audience, keys },
    logStream: { write: (line) => lines.push(line) },
  }).then((app) => ({ app, lines }));
}
const as = (token: string) => ({ "cf-access-jwt-assertion": token });

test("only a token that Access signed for this app is accepted", async () => {
  const verify = createAccessVerifier({
    teamDomain,
    audience,
    keys: createLocalJWKSet(jwks),
  });
  const exp = now() + 60;
  assert.deepEqual(await verify(await sign({ exp })), {
    status: 200,
    email: "pat.example@example.test",
    expiresAt: (exp + 10) * 1000,
  });
  assert.partialDeepStrictEqual(
    await verify(await sign({ email: `\t ${email} ` })),
    { status: 200, email: "pat.example@example.test" },
  );
  // Within the allowance for clock differences.
  assert.equal((await verify(await sign({ exp: now() - 5 }))).status, 200);

  const valid = await sign();
  const [header, payload] = valid.split(".");
  const denied: Record<string, string | string[] | undefined> = {
    missing: undefined,
    empty: "",
    repeated: [valid, valid],
    malformed: "not-a-token",
    expired: await sign({ exp: now() - 30 }),
    "wrong audience": await sign({ aud: ["another-app"] }),
    "wrong issuer": await sign({ iss: "https://other.example.test" }),
    "wrong key": await sign({}, { key: other.privateKey }),
    "unknown key": await sign({}, { key: other.privateKey, kid: "unknown" }),
    "no signature": `${header}.${payload}.`,
    unsecured: new UnsecuredJWT({ email })
      .setIssuer(`https://${teamDomain}`)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .encode(),
    // Signed with the public key as if it were a shared secret.
    HS256: await new SignJWT({ email })
      .setProtectedHeader({ alg: "HS256", kid: "current" })
      .setIssuer(`https://${teamDomain}`)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode(jwks.keys[0].n)),
    "not valid yet": await sign({ nbf: now() + 600 }),
  };
  for (const claim of ["exp", "iat", "iss", "aud"])
    denied[`no ${claim}`] = await sign({ [claim]: undefined });
  for (const [name, token] of Object.entries(denied))
    assert.equal((await verify(token)).status, 401, name);
  for (const value of [undefined, "", " ", 42])
    assert.equal((await verify(await sign({ email: value }))).status, 403);
});

test("keys that can't be fetched give 503, not a refused sign-in", async () => {
  const verifyWith = (fetch: () => Promise<Response>, timeoutDuration = 1000) =>
    createAccessVerifier({
      teamDomain,
      audience,
      keys: createRemoteJWKSet(new URL("https://keys.example.test/certs"), {
        [customFetch]: fetch,
        timeoutDuration,
      }),
    });
  const token = await sign();
  const working = verifyWith(async () => Response.json(jwks));
  assert.equal((await working(token)).status, 200);
  const unknown = await sign({}, { key: other.privateKey, kid: "unknown" });
  assert.equal((await working(unknown)).status, 401);

  const networkError = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("lookup keys.example.test"), {
      code: "ENOTFOUND",
    }),
  });
  const failures: [string, () => Promise<Response>][] = [
    ["network", () => Promise.reject(networkError)],
    ["status", async () => new Response("", { status: 500 })],
    ["redirect", async () => new Response("", { status: 302 })],
    ["not JSON", async () => new Response("<html>")],
    ["malformed", async () => Response.json({ keys: "none" })],
    [
      "unusable key",
      async () =>
        Response.json({ keys: [{ kty: "RSA", kid: "current", n: "", e: "" }] }),
    ],
    [
      "timeout",
      () => Promise.reject(new DOMException("timed out", "TimeoutError")),
    ],
  ];
  for (const [name, fetch] of failures) {
    const result = await verifyWith(fetch)(token);
    assert.equal(result.status, 503, name);
    assert.ok("reason" in result && result.reason, name);
    assert.doesNotMatch(result.reason, /example\.test/);
  }
});

test("by default the keys come from the team's domain", async (t) => {
  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    requested.push(String(url));
    return Response.json(jwks);
  });
  const verify = createAccessVerifier({
    teamDomain: ` ${teamDomain.toUpperCase()} `,
    audience,
  });
  const token = await sign();
  assert.equal((await verify(token)).status, 200);
  assert.equal((await verify(token)).status, 200);
  assert.deepEqual(requested, [`https://${teamDomain}/cdn-cgi/access/certs`]);
});

test("the app won't start without valid Access settings", async () => {
  for (const [access, message] of [
    [{}, /are required/],
    [{ teamDomain: "", audience: "" }, /are required/],
    [{ teamDomain, audience: " " }, /are required/],
    [{ audience }, /are required/],
    ...[
      `https://${teamDomain}`,
      `${teamDomain}/`,
      `${teamDomain}:443`,
      "team",
      "a b.example.test",
      "user@team.example.test",
    ].map((value) => [{ teamDomain: value, audience }, /must be a hostname/]),
  ] as const)
    for (const environment of ["production", "development", "test"])
      await assert.rejects(
        createApp({
          database: ":memory:",
          origin,
          environment,
          testAccess: false,
          access: access as object,
        }),
        message as RegExp,
      );
  // The demo sign-in is for localhost only.
  for (const [environment, address] of [
    ["production", "https://localhost"],
    ["staging", "http://localhost:3000"],
    ["development", origin],
  ])
    await assert.rejects(
      createApp({
        database: ":memory:",
        origin: address,
        environment,
        testAccess: true,
      }),
      /TEST_ACCESS requires/,
    );
});

test("the container's start command reads the Access settings", () => {
  const start = (env: Record<string, string>) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        "./apps/api/node_modules/tsx/dist/loader.mjs",
        "apps/api/src/main.ts",
      ],
      {
        env: {
          PATH: process.env.PATH,
          DATABASE_PATH: ":memory:",
          PUBLIC_URL: origin,
          ...env,
        },
        encoding: "utf8",
        timeout: 20_000,
      },
    );
  const unset = start({ ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" });
  assert.equal(unset.status, 1);
  assert.match(unset.stderr, /ACCESS_TEAM_DOMAIN and ACCESS_AUD are required/);
  const demo = start({
    TEST_ACCESS: "1",
    ACCESS_TEAM_DOMAIN: teamDomain,
    ACCESS_AUD: audience,
  });
  assert.equal(demo.status, 1);
  assert.match(demo.stderr, /TEST_ACCESS requires/);
});

test("requests are authenticated by the token alone, and logs hold no personal data", async () => {
  const { app, lines } = await startApp();
  try {
    const forged = { "cf-access-authenticated-user-email": email };
    assert.equal(
      (await app.inject({ url: "/api/me", headers: forged })).statusCode,
      401,
    );
    // The cookie is Cloudflare's to check. Only the header counts here.
    const token = await sign();
    assert.equal(
      (
        await app.inject({
          url: "/api/me",
          cookies: { CF_Authorization: token },
        })
      ).statusCode,
      401,
    );
    // Nothing from the local stand-in exists in deployment.
    for (const url of ["/test-access/login", "/cdn-cgi/access/logout"])
      assert.equal((await app.inject(url)).statusCode, 404);
    const service = await app.inject({
      url: "/api/me",
      headers: as(await sign({ email: undefined, common_name: "service" })),
    });
    assert.equal(service.statusCode, 403);
    assert.equal((await app.inject("/healthz")).statusCode, 200);

    // The page's first requests arrive together.
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        app.inject({
          url: "/api/me",
          headers: { ...as(token), "cf-access-authenticated-user-email": "x" },
        }),
      ),
    );
    for (const response of responses) {
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json(), { id: 1, name: "pat.example" });
    }
    const sameUser = await app.inject({
      url: "/api/me",
      headers: as(await sign({ email: email.toUpperCase() })),
    });
    assert.equal(sameUser.json().id, 1);

    const log = lines.join("");
    assert.equal(log.match(/login_success/g)?.length, 1);
    assert.equal(log.match(/login_denied/g)?.length, 3);
    assert.doesNotMatch(log, /pat\.example|@/i);
    assert.ok(!log.includes(token.split(".")[2]));
  } finally {
    await app.close();
  }
});

test("an outage of the Access keys gives 503 and is logged as an error", async () => {
  const { app, lines } = await startApp(async () => {
    throw new errors.JWKSTimeout();
  });
  try {
    const response = await app.inject({
      url: "/api/me",
      headers: as(await sign()),
    });
    assert.equal(response.statusCode, 503);
    const entry = lines
      .map((line) => JSON.parse(line))
      .find(({ event }) => event === "access_keys_unavailable");
    assert.equal(entry.level, 50);
  } finally {
    await app.close();
  }
});

test("people can change their own name, and others are told", async () => {
  const { app } = await startApp();
  try {
    const first = as(await sign());
    const second = as(await sign({ email: "sam@example.test" }));
    const long = as(await sign({ email: `${"é".repeat(100)}@example.test` }));
    const rename = (payload: object, headers: object = { origin }) =>
      app.inject({
        method: "POST",
        url: "/api/me",
        headers: { ...first, ...headers },
        payload,
      });
    await app.inject({ url: "/api/me", headers: first });
    const socket = await app.injectWS("/api/events", {
      headers: { ...second, origin },
    });
    const messages: string[] = [];
    socket.on("message", (data) => messages.push(String(data)));

    let notice = once(socket, "message");
    const renamed = await rename({ name: "  Pat Example " });
    assert.equal(renamed.statusCode, 200, renamed.body);
    assert.deepEqual(renamed.json(), { id: 1, name: "Pat Example" });
    await notice;
    // Saving the same name again changes nothing, so nobody is told.
    assert.equal((await rename({ name: "Pat Example" })).statusCode, 200);
    for (const payload of [
      {},
      { name: "" },
      { name: "   " },
      { name: 1 },
      { name: "x".repeat(81) },
      { name: "Sam", id: 2 },
    ])
      assert.equal((await rename(payload)).statusCode, 400);
    for (const headers of [{}, { origin: "https://other.example" }])
      assert.equal((await rename({ name: "Sam" }, headers)).statusCode, 403);
    assert.equal((await rename({ name: "x".repeat(80) })).statusCode, 200);
    assert.equal((await rename({ name: "Pat" })).statusCode, 200);

    // A new person appearing is announced too.
    notice = once(socket, "message");
    const longName = await app.inject({ url: "/api/me", headers: long });
    assert.equal(longName.json().name, "é".repeat(80));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(messages, Array(4).fill("tasks-changed"));
    // The name outlives the token that set it.
    const again = as(await sign({ iat: now() - 1 }));
    assert.equal(
      (await app.inject({ url: "/api/me", headers: again })).json().name,
      "Pat",
    );
    const users = await app.inject({ url: "/api/users", headers: second });
    assert.deepEqual(
      users.json().map(({ name }: { name: string }) => name),
      ["Pat", "sam", "é".repeat(80)],
    );
    socket.terminate();
  } finally {
    await app.close();
  }
});

test("a name is saved even if another request changed it in the meantime", async () => {
  const { app } = await startApp();
  try {
    const headers = { ...as(await sign()), origin };
    const { name } = (await app.inject({ url: "/api/me", headers })).json();
    const socket = await app.injectWS("/api/events", { headers });
    const messages: string[] = [];
    socket.on("message", (data) => messages.push(String(data)));
    const rename = (payload: object) =>
      app.inject({ method: "POST", url: "/api/me", headers, payload });
    // The body is only read after the request is authenticated, so the other
    // rename lands between the two.
    async function* body() {
      assert.equal((await rename({ name: "Other" })).json().name, "Other");
      yield JSON.stringify({ name });
    }
    const response = await app.inject({
      method: "POST",
      url: "/api/me",
      headers: { ...headers, "content-type": "application/json" },
      payload: Readable.from(body()),
    });
    assert.equal(response.statusCode, 200, response.body);
    const stored = (await app.inject({ url: "/api/me", headers })).json();
    assert.deepEqual(stored, { id: 1, name });
    assert.deepEqual(response.json(), stored);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(messages.length, 2);
    socket.terminate();
  } finally {
    await app.close();
  }
});

test(
  "sockets need a token and the right origin, and close when the token expires",
  { timeout: 10_000 },
  async (t) => {
    const { app } = await startApp();
    try {
      // Hooks only apply once the app is ready, which listen() waits for.
      await app.ready();
      const token = await sign();
      for (const headers of [
        { origin },
        { origin, ...as(await sign({ exp: now() - 30 })) },
        { ...as(token) },
        { origin: "https://other.example", ...as(token) },
      ])
        await assert.rejects(app.injectWS("/api/events", { headers }));

      // Tokens stop being accepted 10 seconds after exp.
      const short = await app.injectWS("/api/events", {
        headers: { origin, ...as(await sign({ exp: now() - 9 })) },
      });
      const [code] = await once(short, "close");
      assert.equal(code, 1008);

      // Longer than one timer can wait.
      const timers = t.mock.method(globalThis, "setTimeout");
      const long = await app.injectWS("/api/events", {
        headers: { origin, ...as(await sign({ exp: now() + 60 * 86400 })) },
      });
      assert.ok(
        timers.mock.calls.some(
          ({ arguments: [, delay] }) => delay === 2 ** 31 - 1,
        ),
      );
      timers.mock.restore();
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(long.readyState, long.OPEN);
      long.terminate();
    } finally {
      await app.close();
    }
  },
);

test(
  "a client that never answers doesn't hold up shutdown",
  { timeout: 10_000 },
  async () => {
    const { app } = await startApp();
    let client: ReturnType<typeof connect> | undefined;
    try {
      await app.listen({ port: 0, host: "127.0.0.1" });
      const { port } = app.server.address() as AddressInfo;
      client = connect(port, "127.0.0.1");
      client.write(
        [
          "GET /api/events HTTP/1.1",
          "Host: localhost",
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
          `Origin: ${origin}`,
          `Cf-Access-Jwt-Assertion: ${await sign()}`,
          "\r\n",
        ].join("\r\n"),
      );
      const [answer] = await once(client, "data");
      assert.match(String(answer), /^HTTP\/1\.1 101/);
      client.on("error", () => {});
      // From here on it ignores everything, including the close frame.
    } finally {
      const started = Date.now();
      await app.close();
      const elapsed = Date.now() - started;
      client?.destroy();
      assert.ok(elapsed > 1000 && elapsed < 5000, `Took ${elapsed} ms`);
    }
  },
);
