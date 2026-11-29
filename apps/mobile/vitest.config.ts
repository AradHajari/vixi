import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@hermes/audioinput": path.resolve(__dirname, "../../modules/audioinput/src/index.ts"),
      "@hermes/phonekit": path.resolve(__dirname, "../../modules/phonekit/src/index.ts"),
      "@hermes/spotlight": path.resolve(__dirname, "../../modules/spotlight/src/index.ts"),
      "@hermes/voice": path.resolve(__dirname, "../../modules/voice/src/index.ts"),
      "@time-ui": path.resolve(__dirname, "../../packages/ui/src"),
      "@": path.resolve(__dirname, "src"),
    },
  },
  test: {
    root: path.resolve(__dirname, "../.."),
    include: [
      "apps/mobile/src/**/*.test.ts",
      "apps/mobile/e2e/**/*.test.ts",
      "modules/phonekit/src/**/*.test.ts",
      "modules/voice/src/**/*.test.ts",
      "modules/spotlight/src/**/*.test.ts",
      "modules/audioinput/src/**/*.test.ts",
    ],
    environment: "node",
  },
});
