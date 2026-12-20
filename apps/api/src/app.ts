import Fastify, { LogController } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { join } from "node:path";
import { runBackup, type BackupOptions } from "./backup.js";
import { createJobApp } from "./jobs.js";
import type { WebSocket } from "ws";
import * as oidc from "openid-client";
import { createHash, randomBytes } from "node:crypto";
import { openDatabase } from "./db.js";
import { registerTestIssuer, testAllowedEmails } from "./test-oidc.js";
import type { components } from "../../../packages/shared/src/api.js";
import contract from "../../../packages/shared/openapi.json" with { type: "json" };

const token = () => randomBytes(32).toString("base64url");
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
};
const idleSeconds = 7 * 24 * 3600;

export async function createApp(options: {
  database: string;
  origin: string;
  testOidc: boolean;
  environment: string;
  googleClientId?: string;
  googleClientSecret?: string;
  allowlist?: string[];
  webRoot?: string;
  jobs?: { token: string; backup: BackupOptions };
}) {
  const url = new URL(options.origin);
  const origin = url.origin;
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("PUBLIC_URL must be an HTTP(S) origin");
  if (options.environment === "production" && url.protocol !== "https:")
    throw new Error("Production requires an HTTPS PUBLIC_URL");
  if (
    options.testOidc &&
    (!["test", "development"].includes(options.environment) ||
      new URL(origin).hostname !== "localhost")
  ) {
    throw new Error("Test OIDC requires development/test and localhost");
  }
  const app = Fastify({
    logger: options.environment !== "test",
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  await app.register(cookie);
  await app.register(helmet, {
    strictTransportSecurity: url.protocol === "https:",
    contentSecurityPolicy: {
      directives: {
        connectSrc: ["'self'", origin.replace(/^http/, "ws")],
        ...(url.protocol === "http:" ? { upgradeInsecureRequests: null } : {}),
      },
    },
  });
  await app.register(websocket, { options: { maxPayload: 1024 } });
  const { db, sqlite } = await openDatabase(
    options.database,
    options.jobs?.backup,
  );
  const jobs =
    options.jobs &&
    createJobApp({
      token: options.jobs.token,
      backup: (request) => runBackup(sqlite, options.jobs!.backup, request),
      logging: options.environment !== "test",
    });
  if (jobs) {
    app.decorate("jobs", jobs);
    app.addHook("preClose", async () => jobs.close());
  }
  app.addHook("onClose", async () => {
    await db.destroy();
  });
  const allowed = new Set(
    options.testOidc ? testAllowedEmails : (options.allowlist ?? []),
  );
  async function sessionUser(sessionKey: string) {
    const user = await db
      .selectFrom("sessions")
      .innerJoin("users", "users.id", "sessions.user_id")
      .select(["users.id", "users.name", "users.email"])
      .where("token", "=", sessionKey)
      .where("expires", ">", Date.now())
      .executeTakeFirst();
    return user && allowed.has(user.email) ? user : undefined;
  }
  const connections = new Map<
    WebSocket,
    { sessionKey: string; alive: boolean }
  >();
  async function notifyTasksChanged() {
    for (const [socket, connection] of connections) {
      try {
        if (!(await sessionUser(connection.sessionKey))) {
          socket.close(1008, "Session expired");
        } else if (socket.readyState === socket.OPEN) {
          socket.send("tasks-changed");
        }
      } catch {
        socket.terminate();
      }
    }
  }
  const heartbeat = setInterval(() => {
    for (const [socket, connection] of connections) {
      if (!connection.alive) {
        socket.terminate();
        continue;
      }
      connection.alive = false;
      void sessionUser(connection.sessionKey)
        .then((user) => {
          if (!user) socket.close(1008, "Session expired");
          else if (socket.readyState === socket.OPEN) socket.ping();
        })
        .catch(() => socket.terminate());
    }
  }, 30_000);
  heartbeat.unref();
  app.addHook("preClose", async () => {
    clearInterval(heartbeat);
  });
  let config: oidc.Configuration;
  if (options.testOidc) config = await registerTestIssuer(app, origin);
  else {
    if (
      !options.googleClientId ||
      !options.googleClientSecret ||
      allowed.size === 0
    )
      throw new Error("Google sign-in configuration required");
    config = await oidc.discovery(
      new URL("https://accounts.google.com"),
      options.googleClientId,
      options.googleClientSecret,
    );
    oidc.enableNonRepudiationChecks(config);
  }
  const attempts = new Map<
    string,
    { state: string; nonce: string; verifier: string; expires: number }
  >();
  app.get("/healthz", async () => ({ status: "ok" }));
  if (options.webRoot) {
    await app.register(fastifyStatic, { root: options.webRoot, serve: false });
    await app.register(fastifyStatic, {
      root: join(options.webRoot, "assets"),
      prefix: "/assets/",
      decorateReply: false,
    });
    app.get("/", async (_request, reply) =>
      reply
        .header("Cache-Control", "no-store")
        .sendFile("index.html", { cacheControl: false }),
    );
  }
  app.get("/auth/login", async (_request, reply) => {
    const now = Date.now();
    for (const [id, attempt] of attempts)
      if (attempt.expires < now) attempts.delete(id);
    const id = token();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    attempts.set(id, { state, nonce, verifier, expires: now + 600_000 });
    reply.setCookie("login_attempt", id, { ...cookieOptions, maxAge: 600 });
    return reply.redirect(
      oidc
        .buildAuthorizationUrl(config, {
          redirect_uri: `${origin}/auth/callback`,
          scope: "openid email profile",
          state,
          nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
          code_challenge_method: "S256",
        })
        .toString(),
    );
  });
  app.get("/auth/callback", async (request, reply) => {
    const id = request.cookies.login_attempt ?? "";
    const attempt = attempts.get(id);
    attempts.delete(id);
    reply.clearCookie("login_attempt", cookieOptions);
    if (!attempt || attempt.expires < Date.now()) {
      request.log.info({ event: "login_denied" }, "Login denied");
      return reply.redirect("/?signin=expired");
    }
    try {
      const response = await oidc.authorizationCodeGrant(
        config,
        new URL(request.url, origin),
        {
          expectedState: attempt.state,
          expectedNonce: attempt.nonce,
          pkceCodeVerifier: attempt.verifier,
        },
      );
      const claims = response.claims();
      if (
        !claims ||
        typeof claims.email !== "string" ||
        claims.email_verified !== true ||
        !allowed.has(claims.email)
      ) {
        request.log.info({ event: "login_denied" }, "Login denied");
        return reply.code(403).send({ error: "Sign-in denied" });
      }
      const email = claims.email;
      const subject = claims.sub;
      const name =
        typeof claims.name === "string" ? claims.name : "Household user";
      const session = token();
      const accepted = await db.transaction().execute(async (trx) => {
        let user = await trx
          .selectFrom("users")
          .selectAll()
          .where("email", "=", email)
          .executeTakeFirst();
        if (user && user.subject !== subject) return false;
        if (!user)
          user = await trx
            .insertInto("users")
            .values({ email, subject, name })
            .returningAll()
            .executeTakeFirstOrThrow();
        else if (user.name !== name)
          await trx
            .updateTable("users")
            .set({ name })
            .where("id", "=", user.id)
            .execute();
        if (request.cookies.session)
          await trx
            .deleteFrom("sessions")
            .where("token", "=", hash(request.cookies.session))
            .execute();
        await trx
          .insertInto("sessions")
          .values({
            token: hash(session),
            user_id: user.id,
            expires: Date.now() + idleSeconds * 1000,
          })
          .execute();
        return true;
      });
      if (!accepted) {
        request.log.info({ event: "login_denied" }, "Login denied");
        return reply.code(403).send({ error: "Sign-in denied" });
      }
      reply.setCookie("session", session, {
        ...cookieOptions,
        maxAge: idleSeconds,
      });
      request.log.info({ event: "login_success" }, "Login succeeded");
      return reply.redirect("/");
    } catch {
      request.log.info({ event: "login_denied" }, "Login denied");
      return reply.code(403).send({ error: "Sign-in denied" });
    }
  });
  await app.register(
    async (api) => {
      api.addHook("onRequest", async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const session = request.cookies.session;
        const user = session && (await sessionUser(hash(session)));
        if (!user) return reply.code(401).send({ error: "Sign in required" });
        if (
          (request.headers.upgrade?.toLowerCase() === "websocket" ||
            !["GET", "HEAD", "OPTIONS"].includes(request.method)) &&
          request.headers.origin !== origin
        )
          return reply.code(403).send({ error: "Invalid request origin" });
        request.user = { id: user.id, name: user.name };
        // Passive task refreshes and socket connections do not extend idle sessions.
        if (request.method === "GET" && request.url !== "/api/me") return;
        await db
          .updateTable("sessions")
          .set({ expires: Date.now() + idleSeconds * 1000 })
          .where("token", "=", hash(session))
          .execute();
        reply.setCookie("session", session, {
          ...cookieOptions,
          maxAge: idleSeconds,
        });
      });
      api.get("/events", { websocket: true }, (socket, request) => {
        const connection = {
          sessionKey: hash(request.cookies.session!),
          alive: true,
        };
        connections.set(socket, connection);
        socket.on("pong", () => {
          connection.alive = true;
        });
        socket.on("message", () => socket.close(1008, "Read-only connection"));
        socket.on("close", () => connections.delete(socket));
        socket.on("error", () => {
          connections.delete(socket);
          socket.terminate();
        });
      });
      api.get("/me", async (request) => request.user);
      api.post("/logout", async (request, reply) => {
        const sessionKey = hash(request.cookies.session ?? "");
        await db
          .deleteFrom("sessions")
          .where("token", "=", sessionKey)
          .execute();
        for (const [socket, connection] of connections) {
          if (connection.sessionKey === sessionKey) socket.terminate();
        }
        reply.clearCookie("session", cookieOptions);
        return reply.code(204).send();
      });
      const taskQuery = () =>
        db
          .selectFrom("tasks")
          .leftJoin("users", "users.id", "tasks.completed_by")
          .select([
            "tasks.id",
            "tasks.name",
            "tasks.due_date",
            "tasks.completed_at",
            "users.name as completed_by_name",
          ]);
      api.get("/tasks", async () =>
        taskQuery().orderBy("tasks.id", "desc").execute(),
      );
      api.post<{ Body: components["schemas"]["NewTask"] }>(
        "/tasks",
        { schema: { body: contract.components.schemas.NewTask } },
        async (request, reply) => {
          const name = request.body.name.trim();
          if (!name)
            return reply.code(400).send({ error: "Enter a task name" });
          const now = new Date().toISOString();
          const task = await db
            .insertInto("tasks")
            .values({
              name,
              due_date: request.body.due_date ?? null,
              created_by: request.user.id,
              updated_by: request.user.id,
              created_at: now,
              updated_at: now,
              completed_at: null,
              completed_by: null,
            })
            .returning(["id", "name", "due_date", "completed_at"])
            .executeTakeFirstOrThrow();
          await notifyTasksChanged();
          return reply.code(201).send({ ...task, completed_by_name: null });
        },
      );
      api.post<{ Params: { id: string } }>(
        "/tasks/:id/complete",
        {
          schema: {
            params: {
              type: "object",
              required: ["id"],
              properties: { id: { type: "string", pattern: "^[0-9]+$" } },
            },
          },
        },
        async (request, reply) => {
          const id = Number(request.params.id);
          if (!Number.isSafeInteger(id) || id < 1)
            return reply.code(400).send({ error: "Invalid task ID" });
          const now = new Date().toISOString();
          const task = await db
            .updateTable("tasks")
            .set({
              completed_at: now,
              completed_by: request.user.id,
              updated_at: now,
              updated_by: request.user.id,
            })
            .where("id", "=", id)
            .where("completed_at", "is", null)
            .returning(["id", "name", "due_date", "completed_at"])
            .executeTakeFirst();
          if (task) {
            await notifyTasksChanged();
            return { ...task, completed_by_name: request.user.name };
          }
          const existing = await taskQuery()
            .where("tasks.id", "=", id)
            .executeTakeFirst();
          return existing ?? reply.code(404).send({ error: "Task not found" });
        },
      );
    },
    { prefix: "/api" },
  );
  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    jobs?: FastifyInstance;
  }
  interface FastifyRequest {
    user: { id: number; name: string };
  }
}
