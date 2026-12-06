// Bundle the provisioner worker and the migrate command into dist/ for the runtime image.
// Next.js builds the web app; these two entries run as plain Node processes.
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
  absWorkingDir: root,
  entryPoints: { provisioner: "src/provisioner/main.ts", migrate: "src/provisioner/migrate.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  target: "node26",
  format: "esm",
  sourcemap: true,
  alias: { "@": path.join(root, "src") },
  // Kept as runtime dependencies (native or dynamic requires); installed in the image.
  external: ["pg", "pg-native", "pg-boss", "pino", "dockerode", "ssh2", "cpu-features"],
  banner: {
    js: "import { createRequire as __vixiCreateRequire } from 'node:module'; const require = __vixiCreateRequire(import.meta.url);",
  },
  logLevel: "info",
});
