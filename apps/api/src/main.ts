import { createApp } from "./app.js";

const environment = process.env.NODE_ENV ?? "production";
const testOidc = process.env.TEST_OIDC === "1";
const app = await createApp({
  database: process.env.DATABASE_PATH ?? "household.sqlite",
  origin: process.env.PUBLIC_URL ?? "http://localhost:5173",
  testOidc,
  environment,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  allowlist: process.env.ALLOWLIST?.split(",").map((email) => email.trim()),
  webRoot: process.env.WEB_ROOT,
});

try {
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
