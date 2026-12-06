// Fixture harness for the "one place per thing" chat pass (round 13): /unslop.html?fx=c1|c2|c5|c20|live|research|ask&theme=&w=
// Chat turns with terminal commands and approvals, rendered by the real AssistantTurn. Never shipped.
// CLI: node apps/website/ui-check/unslop-vite.mjs [port]
import { createServer } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { teamHarnessPlugin } from "./team-vite.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = path.resolve(here, "../../shell");
const HARNESS = path.join(here, "unslop-harness.tsx");
const HTML = `<!doctype html><html lang="en" data-theme="light" data-script="latin"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>unslop harness</title></head>
<body><div id="root"></div><script type="module" src="/@fs${HARNESS}"></script></body></html>`;
const page = () => ({
  name: "unslop-page",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (!req.url || !req.url.startsWith("/unslop.html")) return next();
      try { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(await server.transformIndexHtml(req.url, HTML)); } catch (e) { next(e); }
    });
  },
});
export async function startUnslopHarness({ port = 5293, host = "127.0.0.1" } = {}) {
  const server = await createServer({
    configFile: path.join(shell, "vite.config.ts"), root: shell, plugins: [teamHarnessPlugin(), page()],
    server: { port, host, strictPort: true, fs: { strict: false } }, logLevel: "warn", clearScreen: false, optimizeDeps: { entries: [HARNESS] },
  });
  await server.listen();
  return { url: `http://${host}:${port}`, close: () => server.close() };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startUnslopHarness({ port: Number(process.argv[2]) || 5293 });
  console.log(`unslop harness: ${s.url}/unslop.html?fx=c5`);
}
