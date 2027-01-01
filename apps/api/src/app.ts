import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyError,
} from "fastify";
import helmet from "@fastify/helmet";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { nextDate } from "./recurrence.js";
import { openDatabase } from "./db.js";
import {
  accessHeader,
  createAccessVerifier,
  type AccessOptions,
} from "./access.js";
import { acceptableName, nameFromEmail } from "./names.js";
import { suggestionNameKey } from "../../../packages/shared/src/names.js";
import { registerTestAccess } from "./test-access.js";
import type { components } from "../../../packages/shared/src/api.js";
import contract from "../../../packages/shared/openapi.json" with { type: "json" };

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const parsed = new Date(value + "T00:00:00Z");
  return (
    !Number.isNaN(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}
/** The longest delay setTimeout accepts. Anything longer fires at once. */
const longestTimeout = 2 ** 31 - 1;
type ErrorBody = components["schemas"]["Error"];
const unusableName: ErrorBody = {
  error: "The name has no visible characters, or some that aren't allowed",
  code: "invalid_name",
};

export async function createApp(options: {
  database: string;
  origin: string;
  environment: string;
  /** Signs in demo users locally, instead of using Cloudflare Access. */
  testAccess: boolean;
  access?: AccessOptions;
  webRoot?: string;
  /** Receives the log lines. The default is stdout, or nothing in tests. */
  logStream?: { write(line: string): void };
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
    options.testAccess &&
    (!["test", "development"].includes(options.environment) ||
      new URL(origin).hostname !== "localhost")
  ) {
    throw new Error("TEST_ACCESS requires development/test and localhost");
  }
  // Checks the settings before anything else starts.
  const verifyAccess = options.testAccess
    ? undefined
    : createAccessVerifier(options.access ?? {});
  const app = Fastify({
    logger: options.logStream
      ? { stream: options.logStream }
      : options.environment !== "test",
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: error.message });
    // The details, such as a database constraint, are only for the log.
    request.log.error({ err: error }, "Unexpected error");
    return reply.code(status).send({ error: "Something went wrong" });
  });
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
  const { db } = await openDatabase(options.database);
  app.addHook("onClose", async () => {
    await db.destroy();
  });
  const connections = new Map<
    WebSocket,
    { alive: boolean; expiry?: NodeJS.Timeout }
  >();
  function notifyTasksChanged() {
    for (const socket of connections.keys())
      if (socket.readyState === socket.OPEN) socket.send("tasks-changed");
  }
  const heartbeat = setInterval(() => {
    for (const [socket, connection] of connections) {
      if (!connection.alive) {
        socket.terminate();
        continue;
      }
      connection.alive = false;
      if (socket.readyState === socket.OPEN) socket.ping();
    }
  }, 30_000);
  heartbeat.unref();
  app.addHook("preClose", async () => {
    clearInterval(heartbeat);
    for (const connection of connections.values())
      clearTimeout(connection.expiry);
    // The WebSocket plugin has asked each client to close, and waits for the
    // answers. A sleeping device may never answer, so don't let it hold up
    // shutdown.
    setTimeout(() => {
      for (const socket of app.websocketServer.clients) socket.terminate();
    }, 2000).unref();
  });
  const verify = verifyAccess ?? (await registerTestAccess(app));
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
  /** Access decides who may use the app, so anyone it lets in gets a user. */
  async function findOrCreateUser(email: string, log: FastifyBaseLogger) {
    const find = db
      .selectFrom("users")
      .select(["id", "name"])
      .where("email", "=", email);
    const existing = await find.executeTakeFirst();
    if (existing) return existing;
    // The page's first requests arrive together, so another may get here first.
    const created = await db
      .insertInto("users")
      .values({ email, name: nameFromEmail(email) })
      .onConflict((conflict) => conflict.column("email").doNothing())
      .returning(["id", "name"])
      .executeTakeFirst();
    if (!created) return find.executeTakeFirstOrThrow();
    log.info({ event: "login_success", userId: created.id }, "User created");
    notifyTasksChanged();
    return created;
  }
  await app.register(
    async (api) => {
      api.addHook("onRequest", async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const signIn = await verify(request.headers[accessHeader]);
        if (signIn.status === 503) {
          request.log.error(
            { event: "access_keys_unavailable", reason: signIn.reason },
            "Couldn't check an Access token",
          );
          return reply
            .code(503)
            .send({ error: "Can't check sign-ins at the moment" });
        }
        if (signIn.status !== 200) {
          request.log.warn(
            { event: "login_denied", reason: signIn.reason },
            "Login denied",
          );
          return reply.code(signIn.status).send(
            signIn.status === 401
              ? { error: "Sign in required" }
              : ({
                  error: "No email address in the sign-in",
                  code: "no_email",
                } satisfies ErrorBody),
          );
        }
        // Access identifies the browser with a cookie, so other sites could
        // otherwise make changes or open sockets as the person using it.
        if (
          (request.headers.upgrade?.toLowerCase() === "websocket" ||
            !["GET", "HEAD", "OPTIONS"].includes(request.method)) &&
          request.headers.origin !== origin
        )
          return reply.code(403).send({ error: "Invalid request origin" });
        request.user = await findOrCreateUser(signIn.email, request.log);
        request.accessExpiresAt = signIn.expiresAt;
      });
      api.get("/events", { websocket: true }, (socket, request) => {
        const connection: { alive: boolean; expiry?: NodeJS.Timeout } = {
          alive: true,
        };
        connections.set(socket, connection);
        const { accessExpiresAt } = request;
        // The token is only checked when the socket opens, so close it once the
        // token would be refused. The browser reconnects with a new one.
        const closeAtExpiry = () => {
          const remaining = accessExpiresAt - Date.now();
          if (remaining <= 0) return socket.close(1008, "Sign-in expired");
          connection.expiry = setTimeout(
            closeAtExpiry,
            Math.min(remaining, longestTimeout),
          );
          connection.expiry.unref();
        };
        closeAtExpiry();
        socket.on("pong", () => {
          connection.alive = true;
        });
        socket.on("message", () => socket.close(1008, "Read-only connection"));
        socket.on("close", () => {
          clearTimeout(connection.expiry);
          connections.delete(socket);
        });
        // Terminating also emits "close".
        socket.on("error", () => socket.terminate());
      });
      api.get("/me", async (request) => request.user);
      api.post<{ Body: components["schemas"]["UpdateMe"] }>(
        "/me",
        { schema: { body: contract.components.schemas.UpdateMe } },
        async (request, reply) => {
          const name = acceptableName(request.body.name);
          if (!name) return reply.code(400).send(unusableName);
          const { id } = request.user;
          // Compares with the stored name, because another request may have
          // changed it since this one was authenticated.
          const changed = await db
            .updateTable("users")
            .set({ name })
            .where("id", "=", id)
            .where("name", "!=", name)
            .returning("id")
            .executeTakeFirst();
          if (changed) notifyTasksChanged();
          return { id, name };
        },
      );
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
      const newSuggestionSchema = {
        ...contract.components.schemas.NewSuggestion,
        properties: {
          ...contract.components.schemas.NewSuggestion.properties,
          recurrence: contract.components.schemas.Recurrence,
        },
      };
      function suggestionValues(
        name: string,
        recurrence: components["schemas"]["Recurrence"] | undefined,
        userId: number,
        now: string,
      ) {
        return {
          name,
          repeat_mode: recurrence?.mode ?? null,
          repeat_unit: recurrence?.unit ?? null,
          repeat_interval: recurrence?.interval ?? null,
          created_at: now,
          updated_at: now,
          created_by: userId,
          updated_by: userId,
        };
      }
      api.post<{ Body: components["schemas"]["NewSuggestion"] }>(
        "/suggestions",
        { schema: { body: newSuggestionSchema } },
        async (request, reply) => {
          const name = acceptableName(request.body.name);
          if (!name) return reply.code(400).send(unusableName);
          const recurrence = request.body.recurrence;
          const now = new Date().toISOString();
          const created = await db.transaction().execute(async (trx) => {
            const row = await trx
              .insertInto("suggestions")
              .values(suggestionValues(name, recurrence, request.user.id, now))
              .returning("id")
              .executeTakeFirstOrThrow();
            return suggestionQuery(trx)
              .where("id", "=", row.id)
              .executeTakeFirstOrThrow();
          });
          notifyTasksChanged();
          return reply.code(201).send(suggestionResponse(created));
        },
      );
      api.post<{ Body: components["schemas"]["ImportSuggestions"] }>(
        "/suggestions/import",
        {
          schema: {
            body: {
              ...contract.components.schemas.ImportSuggestions,
              properties: {
                suggestions: {
                  ...contract.components.schemas.ImportSuggestions.properties
                    .suggestions,
                  items: newSuggestionSchema,
                },
              },
            },
          },
        },
        async (request, reply) => {
          const now = new Date().toISOString();
          const entries: ReturnType<typeof suggestionValues>[] = [];
          for (const input of request.body.suggestions) {
            const name = acceptableName(input.name);
            if (!name) return reply.code(400).send(unusableName);
            entries.push(
              suggestionValues(name, input.recurrence, request.user.id, now),
            );
          }
          const created = await db.transaction().execute(async (trx) => {
            const names = new Set(
              (
                await trx.selectFrom("suggestions").select("name").execute()
              ).map((row) => suggestionNameKey(row.name)),
            );
            const fresh = entries.filter((entry) => {
              const key = suggestionNameKey(entry.name);
              if (names.has(key)) return false;
              names.add(key);
              return true;
            });
            if (!fresh.length) return [];
            // A single writer and this transaction make duplicate checking and insertion atomic.
            const rows = await trx
              .insertInto("suggestions")
              .values(fresh)
              .returning("id")
              .execute();
            return (
              await suggestionQuery(trx)
                .where(
                  "id",
                  "in",
                  rows.map((row) => row.id),
                )
                .orderBy("id")
                .execute()
            ).map(suggestionResponse);
          });
          if (created.length) notifyTasksChanged();
          return {
            created,
            skipped: entries.length - created.length,
          } satisfies components["schemas"]["ImportSuggestionsResult"];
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
          if (!Number.isSafeInteger(id) || id < 1)
            return reply.code(400).send({ error: "Invalid suggestion" });
          const name = acceptableName(request.body.name);
          if (!name) return reply.code(400).send(unusableName);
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
          notifyTasksChanged();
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
      const userExists = async (database: typeof db, id: number) =>
        !!(await database
          .selectFrom("users")
          .select("id")
          .where("id", "=", id)
          .executeTakeFirst());
      api.get("/users", async () =>
        db.selectFrom("users").select(["id", "name"]).orderBy("name").execute(),
      );
      function taskValues(
        name: string,
        due: string | null,
        recurrence: components["schemas"]["Recurrence"] | undefined,
        responsible: number | null,
        userId: number,
        now: string,
      ) {
        return {
          name,
          responsible_by: responsible,
          due_date: due,
          created_by: userId,
          updated_by: userId,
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
        };
      }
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
          const name = acceptableName(request.body.name);
          const due = request.body.due_date ?? null;
          const recurrence = request.body.recurrence;
          const responsible = request.body.responsible_by ?? null;
          if (!name) return reply.code(400).send(unusableName);
          if (recurrence && !due)
            return reply
              .code(400)
              .send({ error: "Enter a first due date for repeating tasks" });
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
            if (responsible !== null && !(await userExists(trx, responsible)))
              return null;
            const task = await trx
              .insertInto("tasks")
              .values(
                taskValues(
                  name,
                  due,
                  recurrence,
                  responsible,
                  request.user.id,
                  now,
                ),
              )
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
          notifyTasksChanged();
          return reply.code(201).send(created);
        },
      );
      api.post<{ Body: components["schemas"]["AddSelectedSuggestions"] }>(
        "/tasks/from-suggestions",
        {
          schema: { body: contract.components.schemas.AddSelectedSuggestions },
        },
        async (request, reply) => {
          const { suggestions, first_due_date: due } = request.body;
          if (!validDate(due))
            return reply.code(400).send({ error: "Invalid first due date" });
          const now = new Date().toISOString();
          const result = await db.transaction().execute(async (trx) => {
            const available = await suggestionQuery(trx)
              .where(
                "id",
                "in",
                suggestions.map(({ id }) => id),
              )
              .execute();
            const byId = new Map(available.map((row) => [row.id, row]));
            const rows = [];
            for (const selected of suggestions) {
              const row = byId.get(selected.id);
              if (!row?.enabled || row.version !== selected.version)
                return { error: 409 } as const;
              rows.push(row);
            }
            const names = new Set(
              (
                await trx
                  .selectFrom("tasks")
                  .select("name")
                  .where("completed_at", "is", null)
                  .where("skipped_at", "is", null)
                  .execute()
              ).map(({ name }) => suggestionNameKey(name)),
            );
            const values: ReturnType<typeof taskValues>[] = [];
            for (const row of rows) {
              const key = suggestionNameKey(row.name);
              if (names.has(key)) continue;
              names.add(key);
              const recurrence =
                row.repeat_mode && row.repeat_unit && row.repeat_interval
                  ? {
                      mode: row.repeat_mode,
                      unit: row.repeat_unit,
                      interval: row.repeat_interval,
                    }
                  : undefined;
              if (
                !acceptableName(row.name) ||
                (recurrence &&
                  !nextDate(
                    due,
                    recurrence.interval,
                    recurrence.unit,
                    Number(due.slice(-2)),
                  ))
              )
                return { error: 400 } as const;
              values.push(
                taskValues(
                  row.name.trim(),
                  recurrence ? due : null,
                  recurrence,
                  null,
                  request.user.id,
                  now,
                ),
              );
            }
            const created = values.length
              ? await trx
                  .insertInto("tasks")
                  .values(values)
                  .returning("id")
                  .execute()
              : [];
            const tasks = created.length
              ? await taskQuery(trx)
                  .where(
                    "tasks.id",
                    "in",
                    created.map(({ id }) => id),
                  )
                  .orderBy("tasks.id", "desc")
                  .execute()
              : [];
            return {
              created: tasks,
              skipped: suggestions.length - tasks.length,
            };
          });
          if (result.error !== undefined)
            return reply.code(result.error).send({
              error:
                result.error === 409
                  ? "Selected suggestions changed. Review the library and select again."
                  : "Invalid suggestion or repeat date",
            });
          if (result.created.length) notifyTasksChanged();
          return result satisfies components["schemas"]["AddSelectedSuggestionsResult"];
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
            let repeated = false;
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
                ) {
                  repeated = true;
                  return taskQuery(trx)
                    .where("tasks.id", "=", id)
                    .executeTakeFirstOrThrow();
                }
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
                if (!(await userExists(trx, person))) return 400;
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
                return "next_occurrence_changed";
              const audit = {
                version: task.version + 1,
                updated_at: now,
                updated_by: request.user.id,
              };
              if (action === "responsibility") {
                const responsible = body!.responsible_by ?? null;
                if (
                  responsible !== null &&
                  !(await userExists(trx, responsible))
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
            if (result === "next_occurrence_changed")
              return reply.code(409).send({
                error: "The next occurrence has changed",
                code: result,
              } satisfies ErrorBody);
            if (typeof result === "number")
              return reply.code(result).send({
                error:
                  result === 409
                    ? "Task changed or action is no longer available"
                    : result === 404
                      ? "Task not found"
                      : "Invalid task change",
              });
            if (!repeated) notifyTasksChanged();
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
  interface FastifyRequest {
    user: { id: number; name: string };
    accessExpiresAt: number;
  }
}
