// Renders every ```mermaid fence of the Markdown files in a folder through the real chat Markdown component (cs-render harness)
// and reports parsed / failed per diagram, with screenshots. Never shipped.
// Usage: node apps/website/ui-check/cs-mermaid-check.mjs <dir-with-md> <out-dir> [theme=light] [width=1000]
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { startCsHarness } from "./cs-render-vite.mjs";

const [dir, out, theme = "light", width = "1000"] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const srv = await startCsHarness({ port: 5293 });
const b = await chromium.launch();
const results = [];
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".md")).sort()) {
  const md = fs.readFileSync(path.join(dir, f), "utf8");
  const n = (md.match(/^```mermaid/gm) ?? []).length;
  if (!n) { results.push({ file: f, diagrams: 0, ok: 0, failed: 0 }); continue; }
  const ctx = await b.newContext({ viewport: { width: Number(width), height: 900 } });
  const p = await ctx.newPage();
  await p.addInitScript((m) => { window.__CS_MD = m; }, md);
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(`${srv.url}/cs.html?fx=custom&theme=${theme}`);
  await p.waitForSelector('[data-testid="page"]');
  await p.waitForFunction((k) => document.querySelectorAll('[data-testid="mermaid"],[data-testid="mermaid-error"]').length >= k && !document.querySelector('[data-testid="mermaid-skeleton"]'), n, { timeout: 30000 }).catch(() => {});
  const ok = await p.locator('[data-testid="mermaid"]').count();
  const failed = await p.locator('[data-testid="mermaid-error"]').count();
  // sizing: any diagram wider than its card (horizontal overflow of the page) or an svg text clipped by its viewBox
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
  await p.screenshot({ path: path.join(out, `${f.replace(/\.md$/, "")}-${theme}-${width}.png`), fullPage: true });
  results.push({ file: f, diagrams: n, ok, failed, pageOverflow: overflow, errs: [...new Set(errs)].slice(0, 2) });
  await ctx.close();
}
await b.close(); await srv.close();
const tot = results.reduce((a, r) => ({ d: a.d + r.diagrams, ok: a.ok + r.ok }), { d: 0, ok: 0 });
for (const r of results) console.log(JSON.stringify(r));
console.log(`PARSE RATE ${tot.ok}/${tot.d} diagrams (${theme}, ${width}px)`);
