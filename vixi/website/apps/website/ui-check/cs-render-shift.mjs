// Streams each fixture (stream=1) and watches layout shift: every animation frame records the height and top of each
// reply part / block; a part that is not the last one changing height or top while later parts exist is a jump.
// Also records the tail's height changes at the skeleton -> real swap. Usage: node cs-render-shift.mjs [fx,...] [w]
import { chromium } from "@playwright/test";
const fxs = (process.argv[2] ?? "code,table,chart,mermaid,math,partial").split(",");
const w = Number(process.argv[3] ?? 820);
const b = await chromium.launch();
for (const fx of fxs) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 } });
  const p = await ctx.newPage();
  await p.addInitScript(() => {
    window.__log = [];
    const sel = () => Array.from(document.querySelectorAll('[data-testid="reply-parts"] > *')).flatMap((part) => part.matches(".tvx-md") ? Array.from(part.children).flatMap((c) => c.classList.contains("md-block") ? Array.from(c.children) : [c]) : [part]);
    const seen = new Map();
    let lastSkel = null;
    const tick = () => {
      const els = sel();
      els.forEach((e, i) => {
        const r = e.getBoundingClientRect(); const h = Math.round(r.height);
        const o = seen.get(e);
        const skel = e.matches('[data-testid$="skeleton"]');
        if (skel) lastSkel = { h, i };
        if (o !== undefined && Math.abs(h - o) > 1 && i < els.length - 1) window.__log.push({ f: performance.now() | 0, i, of: els.length, dh: h - o, k: (e.getAttribute("data-testid") || e.className.toString()).slice(0, 24) });
        if (o === undefined && lastSkel && !skel && e.matches('[data-testid="chart"],[data-testid="mermaid"],[data-testid="mermaid-error"],[data-testid="graph-error"]')) { window.__log.push({ f: performance.now() | 0, swap: true, from: lastSkel.h, to: h, k: e.getAttribute("data-testid") }); lastSkel = null; }
        seen.set(e, h);
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await p.goto(`http://127.0.0.1:5291/cs.html?fx=${fx}&stream=1&step=11`);
  await p.waitForSelector('[data-testid="page"][data-done]', { timeout: 120000 });
  await p.waitForTimeout(1500);
  const log = await p.evaluate(() => window.__log);
  const jumps = log.filter((l) => !l.swap);
  console.log(`${fx} @${w}: ${jumps.length} shifts of earlier blocks, ${log.length - jumps.length} skeleton swaps`);
  for (const l of log.slice(0, 14)) console.log("   ", JSON.stringify(l));
  await ctx.close();
}
await b.close();
