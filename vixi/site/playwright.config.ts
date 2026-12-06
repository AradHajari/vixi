import { defineConfig, devices } from "@playwright/test";

/** Smoke tests against the static export (run `npm run build` first). scripts/serve.mjs mirrors nginx.conf. */
const PORT = 3300;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: process.env.CI ? 2 : 8,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "phone", use: { ...devices["Pixel 7"] }, testMatch: /(routes|interactions)\.spec\.ts/ },
  ],
  webServer: { command: `node scripts/serve.mjs ${PORT}`, url: `http://localhost:${PORT}`, reuseExistingServer: !process.env.CI },
});
