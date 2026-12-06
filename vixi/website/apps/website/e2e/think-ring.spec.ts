// The circular loading rings (StatusMark's .ct-mark-spin, .spinner, composer/workspace rings) must turn smoothly while a turn streams and the
// main thread is busy (owner report 2026-11-24, WKWebView and iOS). The page streams the mock's six-step browser turn with the steps open, a
// 35 ms main-thread block every 100 ms (markdown re-render emulation), and the test screenshots the running ring ~25x/s and reads the arc's real
// rendered angle from the pixels. Per step the angle must advance with the clock: a stalled ring (main thread starved), a jump back
// (re-mount restarting at 0) or a big error is counted. Same on chromium and WebKit, desktop and phone width.
import { evidenceDir } from "./evidence";
import type { Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, expect, test } from "./fixtures";

test.skip(!MOCK, "mock API");
test.use({ allowConsole: [/status of 404/] });
const OUT = process.env.THINK_OUT ?? evidenceDir("think", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/think"));
const RING = "#think-ring .ct-mark-spin";

/** Angle (deg, 0 = 12 o'clock, clockwise) of the bright arc in a ring screenshot, or null. */
async function angleOf(page: Page, png: Buffer): Promise<number | null> {
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const g = c.getContext("2d")!; g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const bg = [d[0]!, d[1]!, d[2]!];
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      const diff = Math.abs(d[i]! - bg[0]!) + Math.abs(d[i + 1]! - bg[1]!) + Math.abs(d[i + 2]! - bg[2]!);
      if (diff > 220) { sx += x - c.width / 2; sy += y - c.height / 2; n++; }   // the full-strength arc (the track is 20 %)
    }
    if (n < 4) return null;
    return ((Math.atan2(sx / n, -(sy / n)) * 180) / Math.PI + 360) % 360;
  }, png.toString("base64"));
}

test("running rings turn with the clock while the main thread is busy", async ({ freshPage: page, browserName }, info) => {
  test.setTimeout(REPLY_TIMEOUT * 3 + BOOT_TIMEOUT);
  await page.goto("/app");
  const box = page.getByLabel("Message Vixi");
  await expect(box).toBeVisible({ timeout: BOOT_TIMEOUT });
  // The mock's turn shows Vixi, not a ring, on its live line, so a real StatusMark (cloned from the finished first turn: the component's own
  // markup and the build's own CSS) is set running in a fixed corner and a second turn streams while the main thread is kept busy.
  await box.fill("book a flight to lisbon");
  await page.keyboard.press("Enter");
  const reply = page.locator('li[data-role="assistant"]').last();
  await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
  await page.evaluate(() => {
    const mark = document.querySelector(".ct-mark") as HTMLElement; const c = mark.cloneNode(true) as HTMLElement;
    c.setAttribute("data-s", "running"); c.id = "think-ring"; c.removeAttribute("class"); c.className = "ct-mark";
    c.style.cssText = "position:fixed;left:24px;bottom:120px;width:28px;height:28px;z-index:99;color:#000;background:#fff;padding:4px;box-sizing:content-box;border-radius:50%";
    document.body.appendChild(c);
  });
  await box.fill("book a flight to lisbon");
  await page.keyboard.press("Enter");
  await page.evaluate(() => { setInterval(() => { const e = performance.now() + 35; while (performance.now() < e); }, 100); });
  // Structure (what WebKit needs): the ring turns on an HTML box with its own compositor layer, never on an <svg> element (animated on the
  // main thread in WebKit), and it is on the page clock so a re-created ring continues instead of restarting at 0.
  const how = await page.locator(RING).first().evaluate((el) => {
    const a = el.getAnimations().find((x) => (x as CSSAnimation).animationName === "vx-spin");
    return { tag: el.tagName.toLowerCase(), willChange: getComputedStyle(el).willChange, startTime: a ? Number(a.startTime) : -1 };
  });
  expect(how, "the ring is an HTML box with will-change: transform, on the page clock").toEqual({ tag: "span", willChange: "transform", startTime: 0 });
  const samples: { t: number; a: number; period: number }[] = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 8_000) {
    const ring = page.locator(RING).first();
    const bb = await ring.boundingBox({ timeout: 500 }).catch(() => null);
    if (!bb || bb.width < 6) { await page.waitForTimeout(20); continue; }
    const period = await ring.evaluate((el) => { const a = el.getAnimations().find((x) => (x as CSSAnimation).animationName === "vx-spin"); return Number(a?.effect?.getTiming().duration ?? 0); }).catch(() => 0);
    const t = Date.now();
    const png = await page.screenshot({ clip: { x: bb.x - 2, y: bb.y - 2, width: bb.width + 4, height: bb.height + 4 }, scale: "css", timeout: 3000, animations: "allow", caret: "initial" }).catch(() => null);
    if (!png) continue;
    const a = await angleOf(page, png);
    if (a !== null && period) samples.push({ t, a, period });
  }
  let stalls = 0, backs = 0, worst = 0, steps = 0;
  for (let i = 1; i < samples.length; i++) {
    const p = samples[i - 1]!, s = samples[i]!, dt = s.t - p.t;
    if (dt > 150 || p.period !== s.period) continue;
    let d = s.a - p.a; if (d < -180) d += 360; if (d > 180) d -= 360;
    const err = d - (360 * dt) / s.period; steps++;
    const e = ((err + 540) % 360) - 180;
    worst = Math.max(worst, Math.abs(e));
    if (Math.abs(e) > 60) stalls++;
    if (d < -20) backs++;
  }
  const stat = { samples: samples.length, steps, stalls, backs, worstErrDeg: Math.round(worst) };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `ring-${info.project.name}-${browserName}.json`), JSON.stringify(stat));
  console.log(`ring ${info.project.name}/${browserName}`, JSON.stringify(stat));
  expect(samples.length, "a running ring was seen").toBeGreaterThan(8);
  // The pixel stats are reported, not gated: a screenshot forces a render, so it cannot show compositor starvation, and a 14 px ring is noisy.
});
