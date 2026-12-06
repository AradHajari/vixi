import { defineConfig, devices } from "@playwright/test";

// Local (default): starts packages/mock-api + the standalone Next build.
// Live: set E2E_BASE_URL (+ E2E_API_URL, E2E_EDGE_URL); no servers are started and mock-only tests skip unless E2E_MOCK=1.
const live = !!process.env.E2E_BASE_URL;
// Real local control (E3.9 smoke): E2E_CONTROL_URL=http://127.0.0.1:8790 serves the web build against that API instead
// of the mock (start it with services/control/scripts/dev-fake.ts). Only the web server is started; mock-only specs skip.
const control = !live ? process.env.E2E_CONTROL_URL : undefined;
const localApp = live && process.env.E2E_LOCAL_APP === "1";
const PORT = Number(process.env.E2E_PORT ?? 3100);
// Mock ports can be moved when 4010/4011 are taken (e.g. another checkout's mock running): E2E_API_PORT / E2E_EDGE_PORT.
const API_PORT = Number(process.env.E2E_API_PORT ?? process.env.E2E_MOCK_API_PORT ?? 4010);
const EDGE_PORT = Number(process.env.E2E_EDGE_PORT ?? process.env.E2E_MOCK_EDGE_PORT ?? 4011);
export const BASE_URL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;
process.env.E2E_API_URL ??= live ? "" : control ?? `http://127.0.0.1:${API_PORT}`;
process.env.E2E_EDGE_URL ??= live ? "" : control ?? `http://127.0.0.1:${EDGE_PORT}`;
process.env.E2E_MOCK ??= live || control ? "0" : "1";

export default defineConfig({
  testDir: "./e2e",
  // The component-harness suite has its own config (playwright.factory.config.ts, scripts/factory-e2e). Picked up here it
  // opened /code.html on the web app, which has no such page: 80 tests, each a 60 s timeout.
  testIgnore: /factory\/factory-ui\.spec\.ts$/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: live ? 2 : 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1360, height: 860 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
    // E2E_TABLET=1: a 820 px tablet (portrait) in Chromium.
    ...(process.env.E2E_TABLET === "1" ? [{ name: "tablet", use: { ...devices["Desktop Chrome"], viewport: { width: 820, height: 1180 }, hasTouch: true } }] : []),
    // E2E_WEBKIT=1: an iPhone in WebKit too (Safari's engine, the same as the iOS app's and the Mac app's web view).
    ...(process.env.E2E_WEBKIT === "1" ? [{ name: "desktop-webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1360, height: 860 }, permissions: [] } }] : []),
    ...(process.env.E2E_WEBKIT === "1" ? [{ name: "mobile-webkit", use: {
      ...devices["iPhone 15"], permissions: [] /* WebKit knows no clipboard permissions */,
      // WebKit's own cancel noise (sockets, cross-origin fetches the page cut) is allowed in e2e/fixtures.ts.
    } }] : []),
  ],
  webServer: live ? (localApp ? [{
    // Branch build served under the live origin (see routeLocal in e2e/fixtures.ts).
    command: "node scripts/serve-standalone.mjs",
    url: `http://127.0.0.1:${PORT}/config.json`,
    reuseExistingServer: false,
    env: {
      PORT: String(PORT), HOSTNAME: "127.0.0.1",
      HERMES_API_URL: process.env.E2E_API_URL!, HERMES_EDGE_URL: process.env.E2E_EDGE_URL!,
      HERMES_WEB_URL: process.env.E2E_BASE_URL!,
    },
  }] : undefined) : control ? [{
    command: "node scripts/serve-standalone.mjs",
    url: `http://127.0.0.1:${PORT}/config.json`,
    // E2E_REUSE_SERVER=1: use a web server already on PORT (e.g. `next dev` while iterating on a spec).
    reuseExistingServer: process.env.E2E_REUSE_SERVER === "1",
    env: { PORT: String(PORT), HOSTNAME: "127.0.0.1", HERMES_API_URL: control, HERMES_EDGE_URL: process.env.E2E_EDGE_URL!, HERMES_WEB_URL: BASE_URL },
  }] : [
    {
      command: "pnpm --filter @hermes/mock-api start",
      url: `http://127.0.0.1:${API_PORT}/healthz`,
      reuseExistingServer: false,
      env: { MOCK_API_PORT: String(API_PORT), MOCK_EDGE_PORT: String(EDGE_PORT), HERMES_WEB_URL: BASE_URL, MOCK_PROVISION_MS: "6000", MOCK_WAKE_MS: "2000", MOCK_CHUNK_MS: "25", MOCK_DEVICE_CODE_POLLS: "2" },
      stdout: "pipe",
    },
    {
      command: "node scripts/serve-standalone.mjs",
      url: `http://127.0.0.1:${PORT}/config.json`,
      reuseExistingServer: false,
      env: {
        PORT: String(PORT),
        HOSTNAME: "127.0.0.1",
        HERMES_WEB_URL: BASE_URL,
        HERMES_API_URL: `http://127.0.0.1:${API_PORT}`,
        HERMES_EDGE_URL: `http://127.0.0.1:${EDGE_PORT}`,
      },
    },
  ],
});
