// sf2-stream harness server: /sf2.html?fx=narrated|live|livecmd|md|compact|compacted&theme=light|dark. Never shipped.
import { createServer } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { teamHarnessPlugin } from "./team-vite.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = path.resolve(here, "../../shell");
const HARNESS = path.join(here, "sf2-stream-harness.tsx");
const HTML = `<!doctype html><html lang="en" data-theme="light" data-script="latin"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>sf2 harness</title></head>
<body><div id="root"></div><script type="module" src="/@fs${HARNESS}"></script></body></html>`;
const page = () => ({
  name: "sf2-page",
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (!req.url || !req.url.startsWith("/sf2.html")) return next();
      try { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(await server.transformIndexHtml(req.url, HTML)); } catch (e) { next(e); }
    });
  },
});
export async function startSf2Harness({ port = 5297, host = "127.0.0.1" } = {}) {
  const server = await createServer({
    configFile: path.join(shell, "vite.config.ts"), root: shell, plugins: [teamHarnessPlugin(), page()],
    server: { port, host, strictPort: true, fs: { strict: false } }, logLevel: "warn", clearScreen: false, optimizeDeps: { entries: [HARNESS] },
  });
  await server.listen();
  return { url: `http://${host}:${port}`, close: () => server.close() };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startSf2Harness({ port: Number(process.argv[2]) || 5297 });
  console.log(`sf2 harness: ${s.url}/sf2.html?fx=c5`);
}
