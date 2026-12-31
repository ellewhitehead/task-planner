import { createApp } from "./app.js";

const app = await createApp({
  database: process.env.DATABASE_PATH ?? "household.sqlite",
  origin: process.env.PUBLIC_URL ?? "http://localhost:5173",
  environment: process.env.NODE_ENV ?? "production",
  testAccess: process.env.TEST_ACCESS === "1",
  access: {
    teamDomain: process.env.ACCESS_TEAM_DOMAIN,
    audience: process.env.ACCESS_AUD,
  },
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
