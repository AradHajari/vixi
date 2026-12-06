import { open, signUp, send, OUT } from "./lib.mjs";
import { writeFileSync } from "node:fs";
const results = {};
for (const [name, opts] of [["desktop", { w: 1280, h: 800 }], ["phone", { w: 390, h: 844, mobile: true }]]) {
  const { browser, page, errors } = await open({ ...opts, tag: "scroll-" + name, video: name === "desktop" });
  await signUp(page);
  // frame timing + layout shift sampling in the page
  await page.evaluate(() => {
    window.__f = []; window.__cls = 0;
    let last = performance.now();
    const tick = (n) => { window.__f.push(n - last); last = n; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    window.__shifts = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { const grow = e.sources.every((x) => x.node?.closest?.('[data-role=assistant][data-status=streaming]') || x.node?.classList?.contains?.('ct-turn')); if (grow) window.__grow = (window.__grow || 0) + e.value; else window.__cls += e.value; window.__shifts.push({ v: +e.value.toFixed(4), t: Math.round(e.startTime), s: e.sources.map((x) => (x.node?.className?.toString?.() || x.node?.nodeName || "?").slice(0, 60)) }); } }).observe({ type: "layout-shift", buffered: true });
  });
  await send(page, "write something long");
  const sc = page.getByTestId("messages");
  await page.waitForFunction(() => { const el = document.querySelector("[data-testid=messages]"); return el.scrollHeight > el.clientHeight * 1.8; }, null, { timeout: 30000 });
  const stuckAtBottom = await sc.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 30);
  // scroll up mid-stream
  await sc.hover();
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(150);
  const top1 = await sc.evaluate((el) => el.scrollTop);
  await page.waitForTimeout(2500);
  const top2 = await sc.evaluate((el) => el.scrollTop);
  const pill = await page.getByText("Jump to latest").evaluate((el) => +getComputedStyle(el.closest("button")).opacity);
  await page.screenshot({ path: OUT + `scrolled-up-${name}.png` });
  await page.getByText("Jump to latest").click();
  await page.waitForTimeout(900);
  const back = await sc.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 30);
  await page.waitForFunction(() => !document.querySelector('[data-role=assistant][data-status=streaming]'), null, { timeout: 40000 });
  const perf = await page.evaluate(() => {
    const f = window.__f.slice(10).sort((a, b) => a - b); const n = f.length;
    return { frames: n, p50: +f[Math.floor(n * .5)].toFixed(1), p95: +f[Math.floor(n * .95)].toFixed(1), worst: +f[n - 1].toFixed(1), over33: f.filter((x) => x > 33.4).length, clsOutsideStreamingTurn: +window.__cls.toFixed(4), clsStreamingGrowth: +(window.__grow || 0).toFixed(4), shifts: window.__shifts.slice(0, 8) };
  });
  results[name] = { stuckAtBottom, heldWhenScrolledUp: Math.abs(top2 - top1) < 2, pillOpacity: pill, pillReturnsToBottom: back, perf, errors };
  await browser.close();
}
console.log(JSON.stringify(results, null, 1));
writeFileSync(OUT + "scroll-perf.json", JSON.stringify(results, null, 1));
