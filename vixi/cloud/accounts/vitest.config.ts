import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = fileURLToPath(new URL("./src", import.meta.url));

/** Env shared by every test project; nothing here is a real secret. */
const testEnv: Record<string, string> = {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  VIXI_BASE_URL: "https://app.vixi.test",
  VIXI_AGENTS_ORIGIN: "https://agents.vixi.test",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-0123",
  VIXI_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  LITELLM_URL: "http://litellm.test:4000",
  LITELLM_MASTER_KEY: "sk-test-master",
  VIXI_MODELS_PUBLIC_URL: "https://models.vixi.test/v1",
  SABLIER_URL: "http://sablier.test:10000",
};

export default defineConfig({
  resolve: { alias: { "@": src } },
  test: {
    env: testEnv,
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["tests/unit/**/*.test.ts"], environment: "node" },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/integration/global-setup.ts"],
          setupFiles: ["tests/integration/setup-env.ts"],
          // One database: run files one at a time.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        extends: true,
        test: {
          name: "docker",
          include: ["tests/docker/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/integration/global-setup.ts"],
          setupFiles: ["tests/integration/setup-env.ts"],
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
