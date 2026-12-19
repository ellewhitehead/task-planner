import { createApp } from "./app.js";
const app = await createApp({
  database: process.env.DATABASE_PATH ?? "household.sqlite",
  origin: process.env.PUBLIC_URL ?? "http://localhost:5173",
  testOidc: process.env.TEST_OIDC === "1",
  environment: process.env.NODE_ENV ?? "production",
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  allowlist: process.env.ALLOWLIST?.split(",").map((email) => email.trim()),
});
await app.listen({ port: 3000, host: "127.0.0.1" });
