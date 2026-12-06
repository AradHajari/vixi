// Drives the renderers in real Chromium (harness on :5291): chart menu + tooltip, mermaid zoom/pan/full screen/Esc,
// table sort + copy + CSV, code copy. Prints PASS/FAIL lines; screenshots go to qa-archive/.../drive/.
import { chromium } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
const out = path.join(process.env.HOME, "dev/vixi-root/qa-archive/chat-surface/cs-render/drive");
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const res = [];
const check = (name, ok, extra = "") => { res.push(ok); console.log(ok ? "PASS" : "FAIL", name, extra); };
async function open(fx, w = 1360, h = 860, theme = "light") {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, permissions: ["clipboard-read", "clipboard-write"], acceptDownloads: true });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.log("pageerror", e.message));
  await p.goto(`http://127.0.0.1:5291/cs.html?fx=${fx}&theme=${theme}`);
  await p.waitForSelector('[data-testid="page"]');
  await p.waitForTimeout(fx === "mermaid" || fx === "chart" ? 3000 : 800);
  return { ctx, p };
}
// chart
{
  const { ctx, p } = await open("chart");
  const card = p.locator('[data-testid="chart"]').first();
  const dl = card.getByRole("button", { name: /download/i }).first();
  await dl.click();
  await p.waitForTimeout(400);
  const menu = p.getByRole("menu").first();
  const vis = await menu.isVisible().catch(() => false);
  check("chart menu opens", vis);
  if (vis) {
    const items = await menu.getByRole("menuitem").all();
    let allTop = true;
    for (const it of items) { const bb = await it.boundingBox(); const top = await p.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && !!e.closest('[role="menuitem"],[role="menu"]'); }, [bb.x + bb.width / 2, bb.y + bb.height / 2]); allTop &&= top; }
    check("chart menu items are on top (not clipped)", allTop, `${items.length} items`);
    await p.screenshot({ path: `${out}/chart-menu.png`, clip: { x: 150, y: 0, width: 1050, height: 400 } });
    const [d] = await Promise.all([p.waitForEvent("download", { timeout: 4000 }).catch(() => null), items[items.length - 1].click()]);
    check("CSV download fires", !!d, d?.suggestedFilename());
  }
  const svg = card.locator("svg[role=img]");
  const bb = await svg.boundingBox();
  await p.mouse.move(bb.x + bb.width * 0.3, bb.y + bb.height * 0.5);
  await p.waitForTimeout(300);
  check("chart tooltip on hover", await p.locator('[data-testid="chart-tooltip"]').first().isVisible().catch(() => false));
  await p.screenshot({ path: `${out}/chart-tooltip.png`, clip: { x: 150, y: 0, width: 1050, height: 420 } });
  await ctx.close();
}
// mermaid
{
  const { ctx, p } = await open("mermaid");
  const card = p.locator('[data-testid="mermaid"]').first();
  const stage = card.locator(".md-mermaid-stage");
  await card.getByRole("button", { name: "Zoom in" }).click();
  await card.getByRole("button", { name: "Zoom in" }).click();
  await p.waitForTimeout(400);
  const tf = await stage.evaluate((e) => e.style.transform);
  check("mermaid zoom in", /scale\(1\.5/.test(tf), tf);
  const hb = await card.locator(".md-mermaid").boundingBox();
  await p.mouse.move(hb.x + 100, hb.y + 100); await p.mouse.down(); await p.mouse.move(hb.x + 160, hb.y + 140, { steps: 4 }); await p.mouse.up();
  const tf2 = await stage.evaluate((e) => e.style.transform);
  check("mermaid pan", tf2 !== tf && /translate\((?!0px, 0px)/.test(tf2), tf2);
  await card.getByRole("button", { name: "Reset zoom" }).click();
  check("mermaid reset", /scale\(1\)/.test(await stage.evaluate((e) => e.style.transform)));
  await card.getByRole("button", { name: /full screen/i }).click();
  await p.waitForTimeout(500);
  const dlg = p.locator('[role="dialog"][data-testid="mermaid"]');
  check("mermaid full screen opens", await dlg.isVisible());
  await p.screenshot({ path: `${out}/mermaid-full.png` });
  await p.keyboard.press("Escape");
  await p.waitForTimeout(400);
  check("Esc closes full screen", !(await dlg.isVisible().catch(() => false)));
  await card.getByRole("button", { name: "Show source" }).click();
  check("mermaid source toggle", await card.locator(".md-mermaid-src").isVisible());
  const [d] = await Promise.all([p.waitForEvent("download", { timeout: 4000 }).catch(() => null), card.getByRole("button", { name: "Download SVG" }).click()]);
  check("mermaid SVG download", !!d, d?.suggestedFilename());
  await card.getByRole("button", { name: /copy image/i }).click();
  await p.waitForTimeout(800);
  const cl = await p.evaluate(async () => { try { const it = await navigator.clipboard.read(); return it[0]?.types.join(); } catch (e) { return "err " + e.message; } });
  check("mermaid copy image (clipboard png or download fallback)", /png/.test(cl) || (await card.locator('[role="status"]').count()) > 0, cl);
  await ctx.close();
}
// table
{
  const { ctx, p } = await open("table");
  const first = async () => p.locator("tbody tr td:first-child").allInnerTexts();
  const before = await first();
  await p.locator("th", { hasText: "Population" }).click();
  const asc = await first();
  check("table sort asc by number", asc[0] === "Edmonton" && asc[4] === "Toronto", asc.join(","));
  await p.locator("th", { hasText: "Population" }).click();
  const desc = await first();
  check("table sort desc", desc[0] === "Toronto", desc.join(","));
  await p.locator("th", { hasText: "Population" }).click();
  check("table third click restores order", (await first()).join() === before.join());
  // a text column never sorts (it would only scramble a comparison table): no sort button, Enter does nothing
  check("text column is not sortable", (await p.locator("th[data-sortable]", { hasText: "City" }).count()) === 0);
  await p.locator("th", { hasText: "Population" }).focus();
  await p.keyboard.press("Enter");
  check("table keyboard sort (number column)", (await first())[0] === "Edmonton", (await first()).join(","));
  await p.keyboard.press("Enter"); await p.keyboard.press("Enter");
  await p.locator(".md-tablebox").hover();
  await p.getByRole("button", { name: "Copy table" }).click();
  const txt = await p.evaluate(() => navigator.clipboard.readText());
  check("table copy tsv", txt.split("\n").length === 6 && txt.includes("\t"), JSON.stringify(txt.slice(0, 60)));
  const [d] = await Promise.all([p.waitForEvent("download", { timeout: 4000 }).catch(() => null), p.getByRole("button", { name: "Download CSV" }).click()]);
  check("table CSV download", !!d, d?.suggestedFilename());
  await p.screenshot({ path: `${out}/table-sorted.png`, clip: { x: 300, y: 0, width: 760, height: 300 } });
  await ctx.close();
}
// code
{
  const { ctx, p } = await open("code");
  await p.locator(".md-code").first().hover();
  await p.getByRole("button", { name: "Copy code" }).first().click();
  check("code copy", (await p.evaluate(() => navigator.clipboard.readText())).includes("money"));
  await p.getByRole("button", { name: /Show all 40 lines/ }).click();
  await p.waitForTimeout(500);
  check("code expand", await p.getByRole("button", { name: "Show less" }).isVisible());
  await ctx.close();
}
// legend toggle + graph export
{
  const { ctx, p } = await open("chart");
  const card = p.locator('[data-testid="chart"]').first();
  const before = await card.locator('[data-testid="chart-bar"]').count();
  await card.locator('[data-testid="legend-toggle"]').nth(1).click();
  await p.waitForTimeout(300);
  const after = await card.locator('[data-testid="chart-bar"]').count();
  check("chart legend toggle hides a series", after < before, `${before} -> ${after}`);
  await ctx.close();
  const g = await open("graph", 1360, 860);
  const gc = g.p.locator('[data-testid="graph"]').first();
  const paths = await gc.locator('[data-testid="graph-path"]').count();
  await gc.locator('[data-testid="legend-toggle"]').first().click();
  check("graph legend toggle hides an item", (await gc.locator('[data-testid="graph-path"]').count()) < paths);
  await gc.getByRole("button", { name: /download/i }).first().click();
  const [d] = await Promise.all([g.p.waitForEvent("download", { timeout: 4000 }).catch(() => null), g.p.getByRole("menuitem").first().click()]);
  check("graph PNG download", !!d, d?.suggestedFilename());
  await g.p.screenshot({ path: `${out}/graph.png`, clip: { x: 150, y: 0, width: 1050, height: 560 } });
  await g.ctx.close();
}
await b.close();
console.log(res.filter(Boolean).length + "/" + res.length + " passed");
