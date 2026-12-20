import Fastify, { LogController } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";
import { type BackupRequest, operationIdPattern } from "./backup-request.js";

export function createJobApp(options: {
  token: string;
  backup: (request: BackupRequest) => Promise<"created" | "already-created">;
  logging: boolean;
}) {
  if (!options.token) throw new Error("SCHEDULER_TOKEN is required");
  const app = Fastify({
    logger: options.logging,
    logController: new LogController({ disableRequestLogging: true }),
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expected = digest(`Bearer ${options.token}`);
  let running = false;
  app.addHook("onRequest", async (request, reply) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected))
      return reply.code(401).send({ error: "Unauthorized" });
  });
  app.post<{ Body: BackupRequest }>(
    "/internal/jobs/backup",
    {
      preValidation: async (request) => {
        // The existing scheduler sends a POST with no body.
        if (request.body === undefined) request.body = { mode: "daily" };
      },
      schema: {
        querystring: { type: "object", additionalProperties: false },
        body: {
          oneOf: [
            {
              type: "object",
              properties: { mode: { const: "daily" } },
              required: ["mode"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                mode: { const: "pre-deploy" },
                operationId: {
                  type: "string",
                  minLength: 36,
                  maxLength: 36,
                  pattern: operationIdPattern,
                },
              },
              required: ["mode", "operationId"],
              additionalProperties: false,
            },
          ],
        },
      },
    },
    async (request, reply) => {
      const { mode } = request.body;
      if (running) {
        request.log.warn(
          { job: "backup", mode, outcome: "already-running" },
          "Job rejected",
        );
        return reply.code(409).send({ error: "Backup already running" });
      }
      running = true;
      const started = Date.now();
      request.log.info({ job: "backup", mode, event: "start" }, "Job started");
      try {
        const outcome = await options.backup(request.body);
        request.log.info(
          {
            job: "backup",
            mode,
            event: "end",
            outcome,
            durationMs: Date.now() - started,
          },
          "Job finished",
        );
        return { outcome };
      } catch {
        request.log.error(
          {
            job: "backup",
            mode,
            event: "end",
            outcome: "failed",
            durationMs: Date.now() - started,
          },
          "Job failed",
        );
        return reply.code(500).send({ error: "Backup failed" });
      } finally {
        running = false;
      }
    },
  );
  return app;
}
