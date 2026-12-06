// Serves the helper-tree fixture harness (team-harness.tsx) with the shell's own Vite config (Tailwind, aliases, the
// shared UI), plus one plugin: app-root is swapped for team-app.tsx (a fake signed-in account, no backend), the page is
// served at /team.html, and a contract module a sibling lane has not merged yet resolves to a labelled placeholder, so the
// harness works at every stage of the integration.
// CLI: node apps/website/ui-check/team-vite.mjs [port]   → serves until killed (default 5281).
import { createServer } from "vite";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = path.resolve(here, "../../shell");
const ui = path.resolve(here, "../../../packages/ui/src");
const REAL_APP_ROOT = path.join(ui, "components/app/app-root.tsx");
const FAKE_APP_ROOT = path.join(here, "team-app.tsx");
const HARNESS = path.join(here, "team-harness.tsx");

/** Contract modules of the sibling lanes (docs/handoffs/subagent-tree/ui.md §4) and the names the harness takes from them. */
const OPTIONAL = {
  "components/app/chat/team/team-tree": ["TeamTree"],
  "components/app/chat/team/team-summary": ["TeamSummary"],
  "components/app/chat/team/member-layer": ["MemberLayer"],
  "components/app/chat/team/member-chat": ["MemberChat"],
  "components/app/chat/team/pinned-asks": ["PinnedAsks"],
};
const missing = (rel) => !["tsx", "ts"].some((x) => existsSync(path.join(ui, `${rel}.${x}`)));

function placeholder(rel, names) {
  // A dashed box that says which lane is missing; MemberLayer still shows its children over the thread.
  return `import { createElement as h, forwardRef } from "react";
const box = (name) => forwardRef(function Missing(props, ref) {
  const body = name === "MemberLayer" ? props.children : null;
  return h("div", { ref, "data-missing": name, style: name === "MemberLayer"
    ? { position: "absolute", inset: 0, overflow: "auto", background: "var(--bg)", zIndex: 5 }
    : { margin: "6px 0", padding: "8px 12px", border: "1px dashed var(--border-strong)", borderRadius: 10, font: "12px/16px var(--font-inter, system-ui)", color: "var(--muted)" } },
    body ?? (name + " — ${rel.split("/").pop()} is not merged into this branch yet"));
});
${names.map((n) => `export const ${n} = box(${JSON.stringify(n)});`).join("\n")}
export default {};`;
}

const HTML = `<!doctype html><html lang="en" data-theme="light" data-script="latin"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Helper tree harness</title></head>
<body><div id="root"></div><script type="module" src="/@fs${HARNESS}"></script></body></html>`;

export function teamHarnessPlugin() {
  return {
    name: "team-harness",
    enforce: "pre",
    async resolveId(source, importer, opts) {
      if (!importer || importer.startsWith(FAKE_APP_ROOT)) return null;
      if (/(^|\/)app-root(\.tsx)?$/.test(source)) {
        const r = await this.resolve(source, importer, { ...opts, skipSelf: true });
        if (r && r.id.split("?")[0] === REAL_APP_ROOT) return FAKE_APP_ROOT;
        return null;
      }
      for (const rel of Object.keys(OPTIONAL)) {
        if (source.endsWith(rel) || source.endsWith(rel.split("/").slice(-2).join("/")) && source.startsWith(".")) {
          if (missing(rel)) return `\0team-missing:${rel}`;
        }
      }
      return null;
    },
    load(id) {
      if (!id.startsWith("\0team-missing:")) return null;
      const rel = id.slice("\0team-missing:".length);
      return placeholder(rel, OPTIONAL[rel] ?? []);
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith("/team.html")) return next();
        try {
          const html = await server.transformIndexHtml(req.url, HTML);
          res.setHeader("content-type", "text/html; charset=utf-8");
          res.end(html);
        } catch (e) { next(e); }
      });
    },
  };
}

/** Starts the harness server; `url` + "/team.html?scene=…" opens a scene. */
export async function startTeamHarness({ port = 5281, host = "127.0.0.1" } = {}) {
  const server = await createServer({
    configFile: path.join(shell, "vite.config.ts"), root: shell, plugins: [teamHarnessPlugin()],
    server: { port, host, strictPort: true }, logLevel: process.env.TEAM_VITE_LOG ?? "warn", clearScreen: false,
    optimizeDeps: { entries: [HARNESS] },
  });
  await server.listen();
  return { url: `http://${host}:${port}`, close: () => server.close() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await startTeamHarness({ port: Number(process.argv[2]) || 5281 });
  console.log(`team harness: ${s.url}/team.html?scene=needs-you`);
}
