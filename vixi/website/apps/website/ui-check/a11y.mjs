import { chromium } from "@playwright/test";
import { BASE, signUp, send } from "./lib.mjs";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
const page = await context.newPage();
await signUp(page);
await send(page, "search the web and remember this");
await page.waitForTimeout(1500);
const rm = await page.evaluate(() => {
  const els = [...document.querySelectorAll(".ct *, .md-caret")];
  const animated = els.filter((e) => { const a = getComputedStyle(e); return a.animationName !== "none" && parseFloat(a.animationDuration) > 0.01; });
  return { elements: els.length, stillAnimating: animated.length, sample: animated.slice(0, 3).map((e) => e.className?.toString?.().slice(0, 40)) };
});
await page.waitForFunction(() => !document.querySelector('[data-status=streaming]'), null, { timeout: 30000 });
// keyboard only: focus composer, ArrowUp recalls last message, Tab reaches controls with a visible ring
const ta = page.getByLabel("Message Vixi"); await ta.focus(); await page.keyboard.press("ArrowUp");
const recalled = await ta.inputValue();
const stops = [];
for (let i = 0; i < 6; i++) { await page.keyboard.press("Tab"); stops.push(await page.evaluate(() => { const e = document.activeElement; const cs = getComputedStyle(e); const ring = cs.outlineStyle !== "none" || cs.boxShadow !== "none"; return `${e.getAttribute("aria-label") || e.textContent?.trim().slice(0, 20) || e.tagName}${ring ? " [ring]" : " [NO RING]"}`; })); }
console.log(JSON.stringify({ reducedMotion: rm, recalledLastMessage: recalled, tabStops: stops }, null, 1));
await browser.close();
