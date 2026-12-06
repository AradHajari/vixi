// Software-factory UI suite, harness tier: drives the component harness (ui-check/code-harness.tsx, /code.html?scene=...) with no backend.
// scripts/factory-e2e starts the harness (code-vite.mjs) and sets FACTORY_HARNESS_URL. The app tier (factory-app.spec.ts) uses the normal playwright.config.ts.
// A fresh Playwright Chromium profile per context: never the owner's Chrome.
import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e/factory",
  testMatch: /factory-ui\.spec\.ts/,
  timeout: 25_000,
  expect: { timeout: 5_000 },
  workers: Number(process.env.FACTORY_WORKERS ?? 6),
  reporter: [["list"], ["json"]],
  use: { baseURL: process.env.FACTORY_HARNESS_URL ?? "http://127.0.0.1:5291", trace: "off", screenshot: "off" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 } },
    { name: "phone", use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true } },
  ],
});
