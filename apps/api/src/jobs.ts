import Fastify, { LogController } from "fastify";
import { createHash, timingSafeEqual } from "node:crypto";

export function createJobApp(options: {
  token: string;
  backup: () => Promise<"created" | "already-created">;
  logging: boolean;
}) {
  if (!options.token) throw new Error("SCHEDULER_TOKEN is required");
  const app = Fastify({
    logger: options.logging,
    logController: new LogController({ disableRequestLogging: true }),
  });
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expected = digest(`Bearer ${options.token}`);
  let running = false;
  app.addHook("onRequest", async (request, reply) => {
    if (!timingSafeEqual(digest(request.headers.authorization ?? ""), expected))
      return reply.code(401).send({ error: "Unauthorized" });
  });
  app.post("/internal/jobs/backup", async (request, reply) => {
    if (running) {
      request.log.warn(
        { job: "backup", outcome: "already-running" },
        "Job rejected",
      );
      return reply.code(409).send({ error: "Backup already running" });
    }
    running = true;
    const started = Date.now();
    request.log.info({ job: "backup", event: "start" }, "Job started");
    try {
      const outcome = await options.backup();
      request.log.info(
        {
          job: "backup",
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
  });
  return app;
}
