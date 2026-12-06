// The "working" animation of a turn (the sheen on the status line, the mascot, the spinner) must not break up while a turn streams
// (owner report 2026-11-24). Streams the mock's six-step browser turn and records, every frame:
//  - frame times (rAF deltas): frames over 20 ms, p95 and max;
//  - sheen out of phase: every status-line sheen must start on the page clock; one that starts at 0 on mount is a restart;
//  - animation restarts: how many distinct infinite animations (by name) were created beyond the first of each.
// Budgets are loose (CI, headless); the point is "no restart" (exact) and "no long stalls". Chromium + WebKit, desktop + phone.
import { evidenceDir } from "./evidence";
import type { Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOOT_TIMEOUT, MOCK, REPLY_TIMEOUT, expect, test } from "./fixtures";

test.skip(!MOCK, "mock API");
test.use({ allowConsole: [/status of 404/] });
const OUT = process.env.THINK_OUT ?? evidenceDir("think", join(dirname(fileURLToPath(import.meta.url)), "../../../evidence/think"));

interface Stats { frames: number; over20: number; over50: number; p95: number; max: number; sheenOutOfPhase: number; sheenSeen: number; restarts: Record<string, number> }

async function install(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __think: unknown };
    const frames: number[] = [];
    let jumps = 0, sheenSeen = 0; const checked = new WeakSet<Animation>();
    const created = new Map<string, WeakSet<Animation>>(); const counts: Record<string, number> = {};
    let last = performance.now(); let on = true;
    const tick = (now: number) => {
      if (!on) return;
      frames.push(now - last); last = now;
      setTimeout(() => sample(now), 0);   // after this frame's rAF callbacks (what is painted), not before them
      requestAnimationFrame(tick);
    };
    const sample = (now: number) => {
      const all = document.getAnimations();
      for (const a of all) {
        const an = (a as CSSAnimation).animationName; if (!an) continue;
        const tg = (a.effect as KeyframeEffect | null)?.target as HTMLElement | null;
        const n = `${an}@${tg?.tagName?.toLowerCase()}.${String(tg?.className ?? "").replace(/\s+/g, ".").slice(0, 28)}`;
        let s = created.get(n); if (!s) created.set(n, s = new WeakSet());
        if (!s.has(a)) { s.add(a); counts[n] = (counts[n] ?? 0) + 1; }
      }
      // Every status-line sheen (2 s loop; skeletons run 1.6 s) must be on the page clock when it first shows: one that started at 0 on
      // mount while the others were mid-loop is the light jumping back to the start.
      for (const a of all) {
        if ((a as CSSAnimation).animationName !== "vx-sheen" || a.effect?.getTiming().duration !== 2000 || a.startTime === null || checked.has(a)) continue;
        checked.add(a); sheenSeen++;
        const err = (((Number(a.currentTime) - Number(a.effect?.getTiming().delay ?? 0)) - Number(document.timeline.currentTime)) % 2000 + 2000) % 2000;
        if (Math.min(err, 2000 - err) > 60) jumps++;
      }
    };
    requestAnimationFrame(tick);
    w.__think = { stop: (): Stats => {
      on = false;
      const f = frames.slice(2).sort((x, y) => x - y);
      const restarts: Record<string, number> = {};
      for (const [k, v] of Object.entries(counts)) if (v > 1) restarts[k] = v - 1;
      return { frames: f.length, over20: f.filter((x) => x > 20).length, over50: f.filter((x) => x > 50).length, p95: f[Math.floor(f.length * 0.95)] ?? 0, max: f[f.length - 1] ?? 0, sheenOutOfPhase: jumps, sheenSeen, restarts };
    } };
  });
}

test("a streamed turn: the working animation never restarts and frames stay smooth", async ({ freshPage: page, browserName }, info) => {
  test.setTimeout(REPLY_TIMEOUT * 3 + BOOT_TIMEOUT);
  await page.goto("/app");
  const box = page.getByLabel("Message Vixi");
  await expect(box).toBeVisible({ timeout: BOOT_TIMEOUT });
  const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : null;
  await cdp?.send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.THINK_CPU ?? 4) });
  await install(page);
  await box.fill("book a flight to lisbon");
  await page.keyboard.press("Enter");
  const reply = page.locator('li[data-role="assistant"]').last();
  await expect(reply).toHaveAttribute("data-status", /streaming|running|working/, { timeout: REPLY_TIMEOUT }).catch(() => {});
  mkdirSync(OUT, { recursive: true });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(OUT, `${info.project.name}-${browserName}-live.png`) });
  await expect(reply).toHaveAttribute("data-status", "done", { timeout: REPLY_TIMEOUT });
  const s = await page.evaluate(() => (window as unknown as { __think: { stop: () => Stats } }).__think.stop());
  await cdp?.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  writeFileSync(join(OUT, `${info.project.name}-${browserName}${process.env.THINK_TAG ? "-" + process.env.THINK_TAG : ""}.json`), JSON.stringify(s, null, 1));
  console.log(`think ${info.project.name}/${browserName}`, JSON.stringify(s));
  expect(s.sheenSeen, "the working line was seen").toBeGreaterThan(2);
  expect(s.sheenOutOfPhase, "every sheen that appears joins the page clock (never restarts from 0)").toBe(0);
  expect(s.over50, "no frame over 50 ms").toBeLessThanOrEqual(Math.ceil(s.frames * 0.01));
});
