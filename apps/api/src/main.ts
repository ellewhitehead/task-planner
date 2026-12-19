import { createApp } from "./app.js";
import { parseBackupKey } from "./backup.js";

const environment = process.env.NODE_ENV ?? "production";
const testOidc = process.env.TEST_OIDC === "1";
const schedulerToken = process.env.SCHEDULER_TOKEN;
const backupKey = process.env.BACKUP_KEY;
const backupDirectory = process.env.BACKUP_DIRECTORY;
if (
  environment === "production" ||
  schedulerToken ||
  backupKey ||
  backupDirectory
) {
  if (!schedulerToken || !backupKey || !backupDirectory)
    throw new Error(
      "SCHEDULER_TOKEN, BACKUP_KEY and BACKUP_DIRECTORY are required",
    );
}
if (
  !testOidc &&
  (schedulerToken === "local-demo-scheduler-token" ||
    backupKey === "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
)
  throw new Error(
    "Real Google sign-in requires a distinct scheduler token and backup key",
  );
const app = await createApp({
  database: process.env.DATABASE_PATH ?? "household.sqlite",
  origin: process.env.PUBLIC_URL ?? "http://localhost:5173",
  testOidc,
  environment,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  allowlist: process.env.ALLOWLIST?.split(",").map((email) => email.trim()),
  webRoot: process.env.WEB_ROOT,
  jobs:
    schedulerToken && backupKey && backupDirectory
      ? {
          token: schedulerToken,
          backup: {
            key: parseBackupKey(backupKey),
            directory: backupDirectory,
          },
        }
      : undefined,
});

try {
  if (app.jobs) await app.jobs.listen({ port: 3001, host: "127.0.0.1" });
  await app.listen({
    port: 3000,
    host: process.env.LISTEN_HOST ?? "127.0.0.1",
  });
} catch (error) {
  await app.close();
  throw error;
}

function shutdown() {
  void app.close().catch(() => {
    process.exitCode = 1;
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
