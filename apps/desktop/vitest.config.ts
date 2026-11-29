import { defineConfig } from "vitest/config";
import path from "node:path";
export default defineConfig({
  resolve: { alias: { "@vixi/ui": path.resolve(__dirname, "../../packages/ui/src") }, dedupe: ["react", "react-dom"] },
  test: {
    environment: "happy-dom", include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Node 25+ ships a global localStorage (undefined without --localstorage-file) that shadows happy-dom's.
    poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] }, threads: { execArgv: ["--no-experimental-webstorage"] } },
  },
});
