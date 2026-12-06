// Edge swipe back on a phone, frame by frame, from the fixture harness (team-harness.tsx): a depth-1 helper's chat (the
// main thread shows underneath) and a depth-2 helper's chat (its parent's chat shows underneath, never a dark empty
// underlay). Real touch input (CDP Input.dispatchTouchEvent, so the page gets pointer events as from a finger), held at
// 15 / 45 / 70 % of the width for a still, then released past the commit point; plus a short swipe that springs back.
// Chromium by default, TEAM_BROWSER=webkit for WebKit (synthetic pointer events there: WebKit has no CDP touch).
// Usage: node apps/website/ui-check/team-swipe.mjs [outDir]   (TEAM_BASE = a running harness; TEAM_THEMES=light,dark)
import { chromium, webkit } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startTeamHarness } from "./team-vite.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.argv[2] ?? path.join(here, "../../../docs/handoffs/subagent-tree/evidence/ui/polish2/swipe"));
const WK = process.env.TEAM_BROWSER === "webkit";
const ENGINE = WK ? webkit : chromium;
const THEMES = (process.env.TEAM_THEMES ?? "light,dark").split(",");
const RUN = "run_a1b2c3d4e5f6";
const CASES = [
  { name: "depth1", scene: "deep", focus: `${RUN}:d1`, under: "main thread" },
  { name: "depth2", scene: "deep", focus: `${RUN}:d2`, under: "parent helper" },
  { name: "depth2-rtl", scene: "deep", focus: `${RUN}:d2`, under: "parent helper", q: "&lang=ar" },
];

async function finger(page) {
  if (!WK) {
    const cdp = await page.context().newCDPSession(page);
    const send = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    return { down: (x, y) => send("touchStart", x, y), move: (x, y) => send("touchMove", x, y), up: (x, y) => send("touchEnd", x, y) };
  }
  // WebKit: pointer events straight to the panel (what a finger produces), captured like the real thing.
  const fire = (type, x, y) => page.evaluate(([type, x, y]) => {
    const el = document.elementFromPoint(x, y) ?? document.body;
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y }));
  }, [type, x, y]);
  return { down: (x, y) => fire("pointerdown", x, y), move: (x, y) => fire("pointermove", x, y), up: (x, y) => fire("pointerup", x, y) };
}

/** What shows where the panel no longer covers (12 px in from the leading edge): boxes, not hit-testing (the revealed view is inert). */
const underAt = (page, x, y) => page.evaluate(([x, y]) => {
  const shows = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return getComputedStyle(el).visibility !== "hidden" && r.width > 0 && r.left <= x && r.right >= x && r.top <= y && r.bottom >= y;
  };
  const panel = document.querySelector('[data-testid="member-layer"] .mc-panel:not(.mc-under)');
  const covered = shows(panel);
  const root = [...document.querySelectorAll('[data-testid="messages"]')].find((e) => !e.closest('[data-testid="member-layer"]'));
  const under = covered ? "panel" : shows(document.querySelector('[data-testid="member-under"]')) ? "parent helper" : shows(root) ? "main thread" : "nothing";
  const scrim = document.querySelector(".mc-scrim");
  return { under, scrim: scrim ? Number(getComputedStyle(scrim).opacity).toFixed(2) : null };
}, [x, y]);

async function run(base) {
  mkdirSync(OUT, { recursive: true });
  const browser = await ENGINE.launch();
  const report = [];
  const t0 = Date.now();
  try {
    for (const theme of THEMES) for (const c of CASES) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: !WK, colorScheme: theme });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${base}/team.html?scene=${c.scene}&theme=${theme}&focus=${encodeURIComponent(c.focus)}${c.q ?? ""}`);
      await page.waitForFunction(() => window.__team?.ready, null, { timeout: 60_000 });
      await page.getByTestId("member-layer").waitFor();
      await page.waitForTimeout(900);
      const rtl = !!c.q;
      const vw = 390, y = 420, x0 = rtl ? vw - 6 : 6;
      const at = (p) => (rtl ? vw - 6 - (vw - 12) * p : 6 + (vw - 12) * p);
      const f = await finger(page);
      const tag = `${c.name}-${theme}${WK ? "-webkit" : ""}`;
      const frames = [];
      // A short, slow swipe (under a third, under 0.5 px/ms) that springs back: the chat stays.
      await f.down(x0, y);
      for (let i = 1; i <= 4; i++) { await f.move(at(0.05 * i), y); await page.waitForTimeout(120); }
      await f.up(at(0.2), y);
      await page.waitForTimeout(600);
      const stayed = await page.getByTestId("member-layer").getAttribute("data-state", { timeout: 2000 }).catch(() => "closed");
      if (stayed !== "open") { report.push({ case: c.name, theme, engine: WK ? "webkit" : "chromium", expectUnder: c.under, springBack: stayed, frames: [], after: {}, errors }); await ctx.close(); continue; }
      // The real one: held at 15, 45, 70 %, then let go.
      await f.down(x0, y);
      for (const p of [0.15, 0.45, 0.7]) {
        for (let i = 1; i <= 6; i++) { await f.move(at(p - 0.1 + (0.1 * i) / 6), y); await page.waitForTimeout(12); }
        await page.waitForTimeout(120);
        const file = `${tag}-${Math.round(p * 100)}.png`;
        await page.screenshot({ path: path.join(OUT, file) });
        frames.push({ at: p, file, ...(await underAt(page, rtl ? vw - 12 : 12, y)) });
      }
      const scrollAt = () => page.evaluate(() => ({
        under: document.querySelector('[data-testid="member-under"] .mc-scroller')?.scrollTop ?? null,
        panel: document.querySelector('[data-testid="member-layer"] .mc-panel:not(.mc-under) .mc-scroller')?.scrollTop ?? null,
      }));
      const before = await scrollAt();
      await f.up(at(0.7), y);
      await page.waitForTimeout(260);   // the panel is out (≤ 200 ms), the parent's real chat has taken over
      const landed = await page.evaluate(() => ({
        // Entrance motion replayed on the chat that took over (finite animations still running; spinners excluded).
        running: (document.querySelector('[data-testid="member-layer"] .mc-panel:not(.mc-under)')?.getAnimations({ subtree: true }) ?? [])
          .filter((a) => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.animationName ?? "waapi"),
        under: !!document.querySelector('[data-testid="member-under"]'),
      }));
      await page.screenshot({ path: path.join(OUT, `${tag}-landed.png`) });
      await page.waitForTimeout(440);
      await page.screenshot({ path: path.join(OUT, `${tag}-after.png`) });
      const after = await page.evaluate(() => ({
        layer: document.querySelector('[data-testid="member-layer"]')?.getAttribute("data-state") ?? "closed",
        title: document.querySelector('[data-testid="member-chat"] h2')?.textContent ?? null,
        url: location.search,
      }));
      after.scroll = { underAtRelease: before.under, panelAfter: (await scrollAt()).panel };
      after.landed = landed;
      report.push({ case: c.name, theme, engine: WK ? "webkit" : "chromium", expectUnder: c.under, springBack: stayed, frames, after, errors });
      await ctx.close();
    }
  } finally { await browser.close(); }
  writeFileSync(path.join(OUT, `swipe${WK ? "-webkit" : ""}.json`), JSON.stringify({ at: new Date().toISOString(), wallMs: Date.now() - t0, report }, null, 1));
  for (const r of report) console.log(`${r.engine} ${r.case} ${r.theme}: under ${r.frames.map((x) => x.under).join("/")} (want ${r.expectUnder}); spring-back ${r.springBack}; after → ${r.after.layer} ${r.after.title ?? ""} scroll ${JSON.stringify(r.after.scroll ?? null)} landed ${JSON.stringify(r.after.landed ?? null)}${r.errors.length ? ` ERR ${r.errors[0]}` : ""}`);
  console.log(`${report.length} swipes in ${((Date.now() - t0) / 1000).toFixed(1)} s → ${OUT}`);
}

if (process.env.TEAM_BASE) await run(process.env.TEAM_BASE);
else { const s = await startTeamHarness({ port: Number(process.env.TEAM_PORT) || 5287 }); try { await run(s.url); } finally { await s.close(); } }
