// Layout shift while a long reply streams (desktop + phone), plus stick-to-bottom. Needs the mock + a standalone build running
// (UI_BASE). Prints and writes docs/unified-ui/evidence/cls-stream.json.
import { open, signUp, send, BASE } from "./lib.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
const OUT = new URL("../../../docs/unified-ui/evidence/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const results = {};
for (const [name, opts] of [["desktop", { w: 1280, h: 800 }], ["phone", { w: 390, h: 844, mobile: true }]]) {
  const { browser, page, errors } = await open({ ...opts, tag: "cls-" + name });
  await signUp(page);
  await page.evaluate(() => {
    window.__cls = 0; window.__shifts = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; if (e.value > 0) window.__shifts.push({ v: +e.value.toFixed(4), s: e.sources.map((x) => (x.node?.className?.toString?.() || x.node?.nodeName || "?").slice(0, 50)) }); } }).observe({ type: "layout-shift", buffered: true });
    window.__gap = [];
    const sc = document.querySelector("[data-testid=messages]");
    setInterval(() => { if (document.querySelector("[data-role=assistant][data-status=streaming]")) window.__gap.push(sc.scrollHeight - sc.clientHeight - sc.scrollTop); }, 100);
  });
  await send(page, "write something long");
  await page.waitForFunction(() => { const el = document.querySelector("[data-testid=messages]"); return el.scrollHeight > el.clientHeight * 1.8; }, null, { timeout: 30000 });
  await page.waitForFunction(() => !document.querySelector("[data-role=assistant][data-status=streaming]"), null, { timeout: 60000 });
  const r = await page.evaluate(() => ({ cls: +window.__cls.toFixed(4), shifts: window.__shifts.slice(0, 6), maxGapFromBottomPx: Math.round(Math.max(...window.__gap)), samples: window.__gap.length }));
  results[name] = { ...r, errors };
  await browser.close();
}
console.log(JSON.stringify(results, null, 1));
writeFileSync(OUT + "cls-stream.json", JSON.stringify(results, null, 1));
