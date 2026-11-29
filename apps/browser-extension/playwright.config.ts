import { defineConfig } from "@playwright/test";

// The spec launches its own persistent Chromium with the unpacked extension (dist/); run `pnpm build` first
// (`pnpm e2e` does). HEADED=1 shows the browser.
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
});
