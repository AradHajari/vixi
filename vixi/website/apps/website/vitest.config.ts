import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)), "@vixi/ui": fileURLToPath(new URL("../../packages/ui/src", import.meta.url)) } },
  esbuild: { jsx: "automatic" },
  test: { include: ["lib/**/*.test.ts", "components/**/*.test.ts", "app/**/*.test.ts"], environment: "node" },
});
