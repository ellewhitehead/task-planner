import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./apps/web/e2e",
  use: {
    baseURL: "http://localhost:5173",
    viewport: { width: 360, height: 800 },
  },
  webServer: {
    command: "TEST_OIDC=1 DATABASE_PATH=e2e.sqlite sh scripts/dev.sh",
    url: "http://localhost:5173",
    reuseExistingServer: false,
  },
});
