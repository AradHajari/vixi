import { defineConfig } from "@playwright/test";

/**
 * End-to-end against the real local stack (vixi/cloud/deploy, compose.yaml + compose.dev.yaml):
 * accounts, provisioner, LiteLLM (mock models), Traefik, Sablier and real agent containers.
 * Start the stack first; see vixi/cloud/deploy/README.md.
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 8 * 60_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "https://app.localhost:8443",
    // The dev edge certificate comes from a private CA (scripts/dev-ca.sh).
    ignoreHTTPSErrors: true,
    // Never touch the macOS keychain (it prompts on the owner's screen). Each launch already gets a
    // throwaway profile directory from Playwright.
    launchOptions: { args: ["--use-mock-keychain", "--password-store=basic"] },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
