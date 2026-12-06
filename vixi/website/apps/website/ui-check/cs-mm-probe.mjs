// Probe: geometry of the mindmap root circle vs its label (cs-render harness). Never shipped.
import { chromium, webkit } from "@playwright/test";
import fs from "node:fs";
import { startCsHarness } from "./cs-render-vite.mjs";
const [file, engine = "chromium", theme = "light"] = process.argv.slice(2);
const srv = await startCsHarness({ port: 5294 });
const b = await (engine === "webkit" ? webkit : chromium).launch();
const p = await (await b.newContext({ viewport: { width: 1000, height: 900 } })).newPage();
await p.addInitScript((m) => { window.__CS_MD = m; }, fs.readFileSync(file, "utf8"));
await p.goto(`${srv.url}/cs.html?fx=custom&theme=${theme}`);
await p.waitForSelector('[data-testid="mermaid"]', { timeout: 30000 });
console.log(await p.evaluate(() => {
  const n = document.querySelector('[data-testid="mermaid"] svg .mindmap-node.section-root, [data-testid="mermaid"] svg g.section-root');
  if (!n) return "no root";
  const c = n.querySelector("circle,path,rect"); const t = n.querySelector("text, foreignObject");
  const a = c.getBoundingClientRect(), r = t.getBoundingClientRect();
  return JSON.stringify({ html: n.outerHTML.slice(0, 900), circle: [a.x + a.width / 2, a.y + a.height / 2, a.width], text: [r.x + r.width / 2, r.y + r.height / 2, r.width] });
}));
if (process.env.SHOT) await p.locator(`[data-testid="mermaid"]`).screenshot({ path: process.env.SHOT });
await b.close(); await srv.close();
