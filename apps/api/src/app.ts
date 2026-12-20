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
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { nextDate } from "./recurrence.js";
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
function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const parsed = new Date(value + "T00:00:00Z");
  return (
    !Number.isNaN(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}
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
        const userChanged = !user || user.name !== name;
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
        return { userChanged };
      });
      if (!accepted) {
        request.log.info({ event: "login_denied" }, "Login denied");
        return reply.code(403).send({ error: "Sign-in denied" });
      }
      reply.setCookie("session", session, {
        ...cookieOptions,
        maxAge: idleSeconds,
      });
      if (accepted.userChanged) await notifyTasksChanged();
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
      const suggestionQuery = (database = db) =>
        database
          .selectFrom("suggestions")
          .select([
            "id",
            "name",
            "repeat_mode",
            "repeat_unit",
            "repeat_interval",
            "enabled",
            "version",
          ]);
      const suggestionResponse = <T extends { enabled: number }>(row: T) => ({
        ...row,
        enabled: row.enabled === 1,
      });
      api.get("/suggestions", async () =>
        (await suggestionQuery().orderBy("id").execute()).map(
          suggestionResponse,
        ),
      );
      api.post<{ Body: components["schemas"]["NewSuggestion"] }>(
        "/suggestions",
        {
          schema: {
            body: {
              ...contract.components.schemas.NewSuggestion,
              properties: {
                ...contract.components.schemas.NewSuggestion.properties,
                recurrence: contract.components.schemas.Recurrence,
              },
            },
          },
        },
        async (request, reply) => {
          const name = request.body.name.trim();
          if (!name)
            return reply.code(400).send({ error: "Enter a suggestion name" });
          const recurrence = request.body.recurrence;
          const now = new Date().toISOString();
          const created = await db.transaction().execute(async (trx) => {
            const row = await trx
              .insertInto("suggestions")
              .values({
                name,
                repeat_mode: recurrence?.mode ?? null,
                repeat_unit: recurrence?.unit ?? null,
                repeat_interval: recurrence?.interval ?? null,
                created_at: now,
                updated_at: now,
                created_by: request.user.id,
                updated_by: request.user.id,
              })
              .returning("id")
              .executeTakeFirstOrThrow();
            return suggestionQuery(trx)
              .where("id", "=", row.id)
              .executeTakeFirstOrThrow();
          });
          await notifyTasksChanged();
          return reply.code(201).send(suggestionResponse(created));
        },
      );
      api.post<{
        Params: { id: string };
        Body: components["schemas"]["UpdateSuggestion"];
      }>(
        "/suggestions/:id",
        {
          schema: {
            params: {
              type: "object",
              required: ["id"],
              properties: { id: { type: "string", pattern: "^[0-9]+$" } },
            },
            body: {
              ...contract.components.schemas.UpdateSuggestion,
              properties: {
                ...contract.components.schemas.UpdateSuggestion.properties,
                recurrence: contract.components.schemas.Recurrence,
              },
            },
          },
        },
        async (request, reply) => {
          const id = Number(request.params.id);
          const name = request.body.name.trim();
          if (!Number.isSafeInteger(id) || id < 1 || !name)
            return reply.code(400).send({ error: "Invalid suggestion" });
          const { recurrence, enabled, version } = request.body;
          const updated = await db.transaction().execute(async (trx) => {
            const changed = await trx
              .updateTable("suggestions")
              .set({
                name,
                repeat_mode: recurrence?.mode ?? null,
                repeat_unit: recurrence?.unit ?? null,
                repeat_interval: recurrence?.interval ?? null,
                enabled: enabled ? 1 : 0,
                version: version + 1,
                updated_at: new Date().toISOString(),
                updated_by: request.user.id,
              })
              .where("id", "=", id)
              .where("version", "=", version)
              .returning("id")
              .executeTakeFirst();
            if (!changed) {
              const exists = await suggestionQuery(trx)
                .where("id", "=", id)
                .executeTakeFirst();
              return exists ? 409 : 404;
            }
            return suggestionQuery(trx)
              .where("id", "=", id)
              .executeTakeFirstOrThrow();
          });
          if (typeof updated === "number")
            return reply.code(updated).send({
              error:
                updated === 404
                  ? "Suggestion not found"
                  : "Suggestion has changed",
            });
          await notifyTasksChanged();
          return suggestionResponse(updated);
        },
      );
      const taskQuery = (database = db) =>
        database
          .selectFrom("tasks")
          .leftJoin("users", "users.id", "tasks.completed_by")
          .leftJoin(
            "users as responsible",
            "responsible.id",
            "tasks.responsible_by",
          )
          .leftJoin("users as claimant", "claimant.id", "tasks.claimed_by")
          .select([
            "tasks.id",
            "tasks.name",
            "tasks.due_date",
            "tasks.completed_at",
            "tasks.completed_by",
            "users.name as completed_by_name",
            "tasks.completion_date",
            "tasks.skipped_at",
            "tasks.version",
            "tasks.series_id",
            "tasks.repeat_mode",
            "tasks.repeat_unit",
            "tasks.repeat_interval",
            "tasks.responsible_by",
            "responsible.name as responsible_by_name",
            "tasks.claimed_by",
            "claimant.name as claimed_by_name",
          ]);
      api.get("/tasks", async () =>
        taskQuery().orderBy("tasks.id", "desc").execute(),
      );
      const allowedUser = async (database: typeof db, id: number) =>
        !!(await database
          .selectFrom("users")
          .select("id")
          .where("id", "=", id)
          .where("email", "in", [...allowed])
          .executeTakeFirst());
      api.get("/users", async () =>
        db
          .selectFrom("users")
          .select(["id", "name"])
          .where("email", "in", [...allowed])
          .orderBy("name")
          .execute(),
      );
      api.post<{ Body: components["schemas"]["NewTask"] }>(
        "/tasks",
        {
          schema: {
            body: {
              ...contract.components.schemas.NewTask,
              properties: {
                ...contract.components.schemas.NewTask.properties,
                recurrence: contract.components.schemas.Recurrence,
              },
            },
          },
        },
        async (request, reply) => {
          const name = request.body.name.trim();
          const due = request.body.due_date ?? null;
          const recurrence = request.body.recurrence;
          const responsible = request.body.responsible_by ?? null;
          if (!name || (recurrence && !due))
            return reply.code(400).send({
              error: "Enter a task name and first due date for repeating tasks",
            });
          if (
            recurrence &&
            due &&
            !nextDate(
              due,
              recurrence.interval,
              recurrence.unit,
              Number(due.slice(-2)),
            )
          )
            return reply.code(400).send({ error: "Repeat date out of range" });
          const now = new Date().toISOString();
          const created = await db.transaction().execute(async (trx) => {
            if (responsible !== null && !(await allowedUser(trx, responsible)))
              return null;
            const task = await trx
              .insertInto("tasks")
              .values({
                name,
                responsible_by: responsible,
                due_date: due,
                created_by: request.user.id,
                updated_by: request.user.id,
                created_at: now,
                updated_at: now,
                completed_at: null,
                completed_by: null,
                series_id: recurrence ? randomUUID() : null,
                scheduled_date: recurrence ? due : null,
                anchor_day: recurrence && due ? Number(due.slice(-2)) : null,
                repeat_mode: recurrence?.mode ?? null,
                repeat_interval: recurrence?.interval ?? null,
                repeat_unit: recurrence?.unit ?? null,
              })
              .returning("id")
              .executeTakeFirstOrThrow();
            return taskQuery(trx)
              .where("tasks.id", "=", task.id)
              .executeTakeFirstOrThrow();
          });
          if (!created)
            return reply
              .code(400)
              .send({ error: "Select an available household member" });
          await notifyTasksChanged();
          return reply.code(201).send(created);
        },
      );
      for (const action of [
        "complete",
        "skip",
        "reschedule",
        "correct",
        "undo",
        "claim",
        "release",
        "take-over",
        "responsibility",
      ] as const) {
        api.post<{ Params: { id: string }; Body: unknown }>(
          `/tasks/:id/${action}`,
          {
            schema: {
              params: {
                type: "object",
                required: ["id"],
                properties: { id: { type: "string", pattern: "^[0-9]+$" } },
              },
              ...(action === "complete"
                ? {}
                : {
                    body:
                      action === "reschedule"
                        ? contract.components.schemas.Reschedule
                        : action === "correct"
                          ? contract.components.schemas.Completion
                          : action === "responsibility"
                            ? contract.components.schemas.Responsibility
                            : contract.components.schemas.Version,
                  }),
            },
          },
          async (request, reply) => {
            const id = Number(request.params.id);
            if (!Number.isSafeInteger(id) || id < 1)
              return reply.code(400).send({ error: "Invalid task ID" });
            const raw = request.body;
            const body = raw as
              | Partial<
                  components["schemas"]["Completion"] &
                    components["schemas"]["Reschedule"] &
                    components["schemas"]["Responsibility"]
                >
              | undefined;
            if (
              action === "complete" &&
              raw !== undefined &&
              (raw === null ||
                typeof raw !== "object" ||
                Array.isArray(raw) ||
                Object.keys(raw).some(
                  (key) =>
                    !["version", "completed_by", "completion_date"].includes(
                      key,
                    ),
                ) ||
                !Number.isSafeInteger(body?.version) ||
                body!.version! < 0 ||
                (body?.completed_by !== undefined &&
                  (!Number.isSafeInteger(body.completed_by) ||
                    body.completed_by < 1)) ||
                (body?.completion_date !== undefined &&
                  !validDate(body.completion_date)))
            )
              return reply.code(400).send({ error: "Invalid completion" });
            const instant = new Date();
            const now = instant.toISOString();
            // UTC+14 is the latest possible local calendar date on Earth.
            const latestDate = new Date(instant.getTime() + 14 * 60 * 60 * 1000)
              .toISOString()
              .slice(0, 10);
            if (body?.completion_date && body.completion_date > latestDate)
              return reply
                .code(400)
                .send({ error: "Completion date cannot be in the future" });
            const result = await db.transaction().execute(async (trx) => {
              const task = await trx
                .selectFrom("tasks")
                .selectAll()
                .where("id", "=", id)
                .executeTakeFirst();
              if (!task) return 404;
              const date =
                body?.completion_date ??
                (action === "correct"
                  ? task.completion_date!
                  : now.slice(0, 10));
              const resolved =
                task.completed_at !== null || task.skipped_at !== null;
              const person =
                body?.completed_by ??
                (action === "correct" ? task.completed_by! : request.user.id);
              // Only a matching explicit retry may reuse the existing completion.
              if (action === "complete" && task.completed_at) {
                if (
                  (body === undefined && task.series_id === null) ||
                  (body?.version === task.version - 1 &&
                    date === task.completion_date &&
                    person === task.completed_by)
                )
                  return taskQuery(trx)
                    .where("tasks.id", "=", id)
                    .executeTakeFirstOrThrow();
                return 409;
              }
              if (
                body?.version !== undefined
                  ? body.version !== task.version
                  : task.version !== 0 || task.series_id !== null
              )
                return 409;
              if (resolved && action !== "correct" && action !== "undo")
                return 409;
              if (action === "skip" && !task.series_id) return 409;
              if (action === "reschedule" && task.series_id && !body?.due_date)
                return 409;
              if (action === "correct" && !task.completed_at) return 409;
              if (action === "undo" && !resolved) return 409;
              if (
                action === "complete" ||
                (action === "correct" && body?.completed_by !== undefined)
              ) {
                if (!(await allowedUser(trx, person))) return 400;
              }
              const successor =
                task.series_id && (action === "undo" || action === "correct")
                  ? await trx
                      .selectFrom("tasks")
                      .selectAll()
                      .where("previous_id", "=", id)
                      .executeTakeFirst()
                  : null;
              if (
                task.series_id &&
                (action === "undo" ||
                  (action === "correct" &&
                    task.repeat_mode === "after_completion" &&
                    date !== task.completion_date)) &&
                (!successor ||
                  successor.completed_at ||
                  successor.skipped_at ||
                  successor.due_date !== successor.scheduled_date ||
                  successor.claimed_by !== null ||
                  successor.responsible_by !== task.responsible_by)
              )
                return 409;
              const audit = {
                version: task.version + 1,
                updated_at: now,
                updated_by: request.user.id,
              };
              if (action === "responsibility") {
                const responsible = body!.responsible_by ?? null;
                if (
                  responsible !== null &&
                  !(await allowedUser(trx, responsible))
                )
                  return 400;
                await trx
                  .updateTable("tasks")
                  .set({ ...audit, responsible_by: responsible })
                  .where("id", "=", id)
                  .execute();
              } else if (
                action === "claim" ||
                action === "release" ||
                action === "take-over"
              ) {
                if (
                  (action === "claim" && task.claimed_by !== null) ||
                  (action === "release" && task.claimed_by === null) ||
                  (action === "take-over" &&
                    (task.claimed_by === null ||
                      task.claimed_by === request.user.id))
                )
                  return 409;
                await trx
                  .updateTable("tasks")
                  .set({
                    ...audit,
                    claimed_by: action === "release" ? null : request.user.id,
                  })
                  .where("id", "=", id)
                  .execute();
              } else if (action === "reschedule") {
                await trx
                  .updateTable("tasks")
                  .set({ ...audit, due_date: body?.due_date ?? null })
                  .where("id", "=", id)
                  .execute();
              } else if (action === "undo") {
                if (successor)
                  await trx
                    .deleteFrom("tasks")
                    .where("id", "=", successor.id)
                    .execute();
                await trx
                  .updateTable("tasks")
                  .set({
                    ...audit,
                    completed_at: null,
                    completed_by: null,
                    completion_date: null,
                    skipped_at: null,
                  })
                  .where("id", "=", id)
                  .execute();
              } else {
                const completion = action !== "skip";
                let next: string | null = null;
                let anchor = task.anchor_day;
                if (
                  task.series_id &&
                  task.repeat_interval &&
                  task.repeat_unit &&
                  task.scheduled_date &&
                  task.anchor_day
                ) {
                  const resetsAnchor =
                    task.repeat_mode === "after_completion" && completion;
                  const basis = resetsAnchor ? date : task.scheduled_date;
                  anchor = resetsAnchor
                    ? Number(date.slice(-2))
                    : task.anchor_day;
                  next = nextDate(
                    basis,
                    task.repeat_interval,
                    task.repeat_unit,
                    anchor,
                  );
                  if (next === null) return 400;
                }
                await trx
                  .updateTable("tasks")
                  .set({
                    ...audit,
                    ...(completion
                      ? {
                          completed_at: task.completed_at ?? now,
                          completion_date: date,
                          completed_by: person,
                          claimed_by: null,
                        }
                      : { skipped_at: now, claimed_by: null }),
                  })
                  .where("id", "=", id)
                  .execute();
                if (action === "correct") {
                  if (
                    successor &&
                    task.repeat_mode === "after_completion" &&
                    date !== task.completion_date
                  )
                    await trx
                      .updateTable("tasks")
                      .set({
                        due_date: next,
                        scheduled_date: next,
                        anchor_day: anchor,
                        updated_at: now,
                        updated_by: request.user.id,
                        version: successor.version + 1,
                      })
                      .where("id", "=", successor.id)
                      .execute();
                } else if (next) {
                  await trx
                    .insertInto("tasks")
                    .values({
                      name: task.name,
                      responsible_by: task.responsible_by,
                      due_date: next,
                      scheduled_date: next,
                      previous_id: id,
                      series_id: task.series_id,
                      repeat_mode: task.repeat_mode,
                      repeat_unit: task.repeat_unit,
                      repeat_interval: task.repeat_interval,
                      anchor_day: anchor,
                      created_at: now,
                      updated_at: now,
                      created_by: request.user.id,
                      updated_by: request.user.id,
                    })
                    .execute();
                }
              }
              return taskQuery(trx)
                .where("tasks.id", "=", id)
                .executeTakeFirstOrThrow();
            });
            if (typeof result === "number")
              return reply.code(result).send({
                error:
                  result === 409
                    ? "Task changed or action is no longer available"
                    : result === 404
                      ? "Task not found"
                      : "Invalid task change",
              });
            await notifyTasksChanged();
            return result;
          },
        );
      }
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
