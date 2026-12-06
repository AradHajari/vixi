// Serves the software-factory UI harness (code-harness.tsx) with the shell's Vite config: /code.html?scene=...&theme=...
// CLI: node apps/website/ui-check/code-vite.mjs [port]
import { createServer } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const shell = path.resolve(here, "../../shell");
const HARNESS = path.join(here, "code-harness.tsx");
const HTML = `<!doctype html><html lang="en" data-theme="light" data-script="latin"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Software factory harness</title></head>
<body><div id="root"></div><script type="module" src="/@fs${HARNESS}"></script></body></html>`;
const plugin = () => ({ name: "code-harness", configureServer(server) {
  server.middlewares.use(async (req, res, next) => {
    if (!req.url || !req.url.startsWith("/code.html")) return next();
    try { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(await server.transformIndexHtml(req.url, HTML)); } catch (e) { next(e); }
  });
} });
export async function startCodeHarness({ port = 5291, host = "127.0.0.1" } = {}) {
  const server = await createServer({ configFile: path.join(shell, "vite.config.ts"), root: shell, plugins: [plugin()], server: { port, host, strictPort: true }, logLevel: "warn", clearScreen: false, optimizeDeps: { entries: [HARNESS] } });
  await server.listen();
  return { url: `http://${host}:${port}`, close: () => server.close() };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startCodeHarness({ port: Number(process.argv[2]) || 5291 });
  console.log(`code harness: ${s.url}/code.html?scene=workbench`);
}
