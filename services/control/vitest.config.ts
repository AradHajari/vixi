import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// tsconfig `paths`: the hosted service's modules, or the stub in a tree without them.
const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const closed = at("./src/closed/index.ts");

export default defineConfig({
  resolve: { alias: { "@closed": existsSync(closed) ? closed : at("./src/closed.stub.ts") } },
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000, // generous: a loaded laptop (load > 100) runs single tests 3-5x slower
    hookTimeout: 120_000,
    pool: "forks",
  },
});
