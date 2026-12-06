// Run the `output: "standalone"` build locally exactly like the Docker image does:
// copy .next/static and public next to server.js, then start it. Env (HERMES_API_URL, …) is read at runtime.
import { cpSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// NEXT_DIST_DIR: parallel builds (one per agent/worker) each serve their own dist dir.
const dist = process.env.NEXT_DIST_DIR || ".next";
const standalone = join(root, dist, "standalone/apps/website");
if (!existsSync(join(standalone, "server.js"))) {
  console.error("No standalone build found. Run `pnpm --filter @hermes/website build` first.");
  process.exit(1);
}
cpSync(join(root, dist, "static"), join(standalone, dist, "static"), { recursive: true });
cpSync(join(root, "public"), join(standalone, "public"), { recursive: true });
process.env.HOSTNAME ??= "127.0.0.1";
process.env.PORT ??= "3000";
await import(pathToFileURL(join(standalone, "server.js")).href);
