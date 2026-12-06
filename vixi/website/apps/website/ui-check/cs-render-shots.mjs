// Screenshots of the chat-surface renderers at desktop/tablet/phone, light/dark, RTL, reduced motion.
// Usage: node apps/website/ui-check/cs-render-shots.mjs [fx,...] (harness must run on :5291)
import { chromium } from "@playwright/test";
import path from "node:path";
const out = path.join(process.env.HOME, "dev/vixi-root/qa-archive/chat-surface/cs-render/shots");
const fxs = (process.argv[2] ?? "code,table,callouts,misc,mermaid,chart").split(",");
const sizes = { desktop: [1360, 860], tablet: [820, 1100], phone: [390, 844] };
const combos = [["desktop", "light", "ltr", false], ["desktop", "dark", "ltr", false], ["tablet", "light", "ltr", false], ["phone", "light", "ltr", false], ["phone", "dark", "rtl", true]];
const b = await chromium.launch();
for (const fx of fxs) for (const [size, theme, dir, rm] of combos) {
  const ctx = await b.newContext({ viewport: { width: sizes[size][0], height: sizes[size][1] }, reducedMotion: rm ? "reduce" : "no-preference", permissions: ["clipboard-read", "clipboard-write"] });
  const p = await ctx.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
  await p.goto(`http://127.0.0.1:5291/cs.html?fx=${fx}&theme=${theme}&dir=${dir}`);
  await p.waitForSelector('[data-testid="page"]');
  await p.waitForTimeout(fx === "mermaid" || fx === "chart" ? 3500 : 1200);
  const f = `${out}/${fx}-${size}-${theme}${dir === "rtl" ? "-rtl" : ""}${rm ? "-rm" : ""}.png`;
  await p.screenshot({ path: f, fullPage: true });
  console.log(f.split("/").pop(), errs.length ? `ERRORS: ${[...new Set(errs)].join(" | ")}` : "ok");
  await ctx.close();
}
await b.close();
