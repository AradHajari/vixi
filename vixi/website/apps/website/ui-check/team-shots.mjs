// Screenshot matrix + recordings of the helper tree, helper chats and helper asks (docs/handoffs/subagent-tree/ui.md §10.3)
// from the fixture harness (team-harness.tsx): scenes × viewports × light/dark, one Arabic RTL pass, reduced-motion and
// motion recordings. Headless Chromium only. Starts its own harness server unless TEAM_BASE points at one.
// Usage:
//   node apps/website/ui-check/team-shots.mjs                       # everything
//   node apps/website/ui-check/team-shots.mjs shots [scene,scene] [size,size] [light|dark|both]
//   node apps/website/ui-check/team-shots.mjs rtl | rec [name,name]
// Env: TEAM_OUT (default docs/handoffs/subagent-tree/evidence/ui), TEAM_BASE (a running harness), TEAM_JOBS (parallel pages).
import { chromium, webkit } from "@playwright/test";
import { mkdirSync, writeFileSync, renameSync, existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { startTeamHarness } from "./team-vite.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const OUT = path.resolve(process.env.TEAM_OUT ?? path.join(repo, "docs/handoffs/subagent-tree/evidence/ui"));
const JOBS = Number(process.env.TEAM_JOBS) || Math.max(4, Math.min(12, os.cpus().length - 4));
/** TEAM_BROWSER=webkit shoots in WebKit (Safari's engine); its files end in "-webkit". */
const ENGINE = process.env.TEAM_BROWSER === "webkit" ? webkit : chromium;
const SUFFIX = process.env.TEAM_BROWSER === "webkit" ? "-webkit" : "";

export const SCENES = [
  "idle", "coder-chat", "starting", "running", "needs-you", "approval-path", "question", "helper-chat", "helper-asks", "answered-elsewhere",
  "done", "failed", "stopped", "deep", "long-names", "many", "helper-composer", "helper-done", "unavailable",
];
/** name → [width, height, touch (coarse pointer + mobile)]. */
export const SIZES = {
  "375x667": [375, 667, true], "390x844": [390, 844, true], "360x640": [360, 640, true],
  "820x1180": [820, 1180, true], "1180x820": [1180, 820, false],
  "1024x768": [1024, 768, false], "1440x900": [1440, 900, false], "1920x1080": [1920, 1080, false],
};
/** Extra shots: a scene plus an interaction (skipped with a note when the control isn't there yet). */
const VARIANTS = {
  "needs-you-collapsed": { scene: "needs-you", sizes: ["1440x900", "1024x768"], act: collapseParent },
  "tree-focus": { scene: "running", sizes: ["1440x900", "1024x768"], act: keyboardIntoTree },
  "summary-sheet": { scene: "needs-you", sizes: ["390x844", "375x667", "360x640"], act: openSheet },
  "many-show-all": { scene: "many", sizes: ["1440x900"], act: showAll },
  "helper-composer-typing": { scene: "helper-composer", sizes: ["1440x900", "390x844"], act: typeInComposer },
};

const args = process.argv.slice(2);
const mode = args[0] ?? "all";
const pick = (v, all) => (v ? v.split(",").filter(Boolean) : all);

const log = [];
const note = (s) => { log.push(s); console.log(s); };

async function withServer(fn) {
  if (process.env.TEAM_BASE) return fn(process.env.TEAM_BASE);
  const s = await startTeamHarness({ port: Number(process.env.TEAM_PORT) || 5281 });
  try { return await fn(s.url); } finally { await s.close(); }
}

function ctxOpts(size, theme, extra = {}) {
  const [width, height, touch] = SIZES[size];
  // isMobile is a Chromium-only emulation (Firefox rejects it; WebKit honours it on Linux only).
  const mobile = touch && width < 1000 && ENGINE === chromium;
  return { viewport: { width, height }, deviceScaleFactor: touch ? 2 : 1, isMobile: mobile, hasTouch: touch, colorScheme: theme, ...extra };
}

async function open(page, base, scene, theme, q = "") {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 240)); });
  await page.goto(`${base}/team.html?scene=${scene}&theme=${theme}${q}`);
  await page.waitForFunction(() => window.__team?.ready, null, { timeout: 60000 });
  // The real page sticks to the bottom of the thread.
  await page.evaluate(() => { const s = document.querySelector('[data-testid="messages"]'); if (s) s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(700);
  return errors;
}
async function checks(page) {
  return page.evaluate(() => {
    const d = document.scrollingElement;
    const over = [...document.querySelectorAll("body *")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1) && getComputedStyle(el).position !== "fixed"; }).slice(0, 3).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 2).join(".")}`);
    const rows = [...document.querySelectorAll('[role="treeitem"]')].map((el) => Math.round(el.getBoundingClientRect().height));
    return {
      hscroll: d.scrollWidth > d.clientWidth + 1, overflowing: over,
      placeholders: [...document.querySelectorAll("[data-missing]")].map((e) => e.getAttribute("data-missing")),
      treeRows: rows.length, rowHeights: [...new Set(rows)],
    };
  });
}

/* ---------------- interactions (by role and name: they follow the contract, not one lane's markup) ---------------- */
async function collapseParent(page) {
  const row = page.getByRole("treeitem", { name: /Build and test on the Mac mini/ }).first();
  if (!(await row.count())) return "no treeitem yet";
  await row.focus();
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(500);
}
async function keyboardIntoTree(page) {
  const ta = page.locator("#composer");
  await ta.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(400);
  if (!(await page.locator('[role="treeitem"]:focus').count())) return "↓ did not reach the tree";
}
async function openSheet(page) {
  const btn = page.getByRole("button", { name: /helper/i }).last();
  if (!(await btn.count())) return "no summary row yet";
  await btn.click();
  await page.waitForTimeout(700);
}
async function showAll(page) {
  let b = page.getByTestId("team-show-all").first();
  if (!(await b.count())) b = page.getByRole("button", { name: /Show all|more/ }).first();
  if (!(await b.count())) return "no Show all yet";
  await b.click();
  await page.waitForTimeout(500);
}
async function typeInComposer(page) {
  await page.locator("#composer").click();
  await page.keyboard.type("Skip the flaky test and report what you have", { delay: 5 });
  await page.waitForTimeout(300);
}

/* ---------------- the matrix ---------------- */
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } }));
}

async function shots(base, scenes, sizes, themes, { dir = OUT, q = "", variants = true } = {}) {
  mkdirSync(dir, { recursive: true });
  const browser = await ENGINE.launch();
  const index = [];
  const jobs = [];
  for (const theme of themes) for (const size of sizes) for (const scene of scenes) jobs.push({ scene, size, theme, file: `${scene}-${size}-${theme}${SUFFIX}.png` });
  if (variants) for (const [name, v] of Object.entries(VARIANTS)) for (const theme of themes) for (const size of v.sizes) if (sizes.includes(size)) jobs.push({ scene: v.scene, size, theme, act: v.act, file: `${name}-${size}-${theme}${SUFFIX}.png` });
  const t0 = Date.now();
  try {
    await pool(jobs, JOBS, async (j) => {
      const ctx = await browser.newContext(ctxOpts(j.size, j.theme));
      const page = await ctx.newPage();
      try {
        const errors = await open(page, base, j.scene, j.theme, q);
        const skipped = j.act ? await j.act(page) : undefined;
        if (skipped) { note(`skip ${j.file}: ${skipped}`); return; }
        await page.screenshot({ path: path.join(dir, j.file) });
        const c = await checks(page);
        index.push({ file: j.file, scene: j.scene, size: j.size, theme: j.theme, errors, ...c });
        if (errors.length || c.hscroll || c.overflowing.length) note(`! ${j.file}: ${[...errors, c.hscroll ? "horizontal scroll" : "", ...c.overflowing.map((x) => `overflows: ${x}`)].filter(Boolean).join(" | ")}`);
      } catch (e) { note(`x ${j.file}: ${e.message.split("\n")[0]}`); } finally { await ctx.close(); }
    });
  } finally { await browser.close(); }
  index.sort((a, b) => a.file.localeCompare(b.file));
  writeFileSync(path.join(dir, `index${SUFFIX}.json`), JSON.stringify({ at: new Date().toISOString(), wallMs: Date.now() - t0, shots: index }, null, 1));
  note(`${index.length} shots in ${((Date.now() - t0) / 1000).toFixed(1)} s → ${dir}`);
}

/* ---------------- recordings ---------------- */
async function record(browser, base, name, size, theme, run, extra = {}) {
  const dir = path.join(OUT, "rec", `.tmp-${name}`);
  rmSync(dir, { recursive: true, force: true });
  const [w, h] = SIZES[size];
  const ctx = await browser.newContext(ctxOpts(size, theme, { recordVideo: { dir, size: { width: w, height: h } }, ...extra }));
  try { const r = await run(ctx); if (r) note(`rec ${name}: ${r}`); } catch (e) { note(`rec ${name} failed: ${e.message.split("\n")[0]}`); }
  await ctx.close();
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".webm")) : [];
  files.forEach((f, i) => renameSync(path.join(dir, f), path.join(OUT, "rec", `${name}${files.length > 1 ? `-${String.fromCharCode(97 + i)}` : ""}.webm`)));
  rmSync(dir, { recursive: true, force: true });
}
async function swipeFromEdge(page, rtl = false) {
  const vw = page.viewportSize().width, y = 400;
  const cdp = await page.context().newCDPSession(page);
  const x0 = rtl ? vw - 6 : 6, x1 = rtl ? vw * 0.35 : vw * 0.65;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y }] });
  for (let i = 1; i <= 12; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + ((x1 - x0) * i) / 12, y }] }); await page.waitForTimeout(16); }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
const RECS = {
  "expand-collapse": (b, base) => record(b, base, "expand-collapse", "1440x900", "light", async (ctx) => {
    const p = await ctx.newPage(); await open(p, base, "running", "light");
    const row = p.getByRole("treeitem", { name: /Build and test on the Mac mini/ }).first();
    if (!(await row.count())) return "no treeitem yet";
    await row.focus(); await p.waitForTimeout(500);
    for (let i = 0; i < 2; i++) { await p.keyboard.press("ArrowLeft"); await p.waitForTimeout(900); await p.keyboard.press("ArrowRight"); await p.waitForTimeout(900); }
  }),
  "open-back-zoom": (b, base) => record(b, base, "open-back-zoom", "1440x900", "light", async (ctx) => {
    const p = await ctx.newPage(); await open(p, base, "running", "light");
    const row = p.getByRole("treeitem", { name: /Run the UI tests/ }).first();
    if (!(await row.count())) return "no treeitem yet";
    await p.waitForTimeout(400); await row.click(); await p.waitForTimeout(1600);
    await p.goBack(); await p.waitForTimeout(1400);
  }),
  "push-swipe-phone": (b, base) => record(b, base, "push-swipe-phone", "390x844", "light", async (ctx) => {
    const p = await ctx.newPage(); await open(p, base, "running", "light");
    const err = await openSheet(p); if (err) return err;
    const row = p.getByRole("treeitem", { name: /Run the UI tests/ }).first();
    if (!(await row.count())) return "no treeitem in the sheet";
    await row.tap(); await p.waitForTimeout(1400);
    await swipeFromEdge(p); await p.waitForTimeout(1400);
  }),
  "live-8": (b, base) => record(b, base, "live-8", "1440x900", "light", async (ctx) => {
    const p = await ctx.newPage(); await open(p, base, "live", "light", "&play=1"); await p.waitForTimeout(10500);
  }),
  "approve-a-resolves-b": (b, base) => record(b, base, "approve-a-resolves-b", "1024x768", "light", async (ctx) => {
    const a = await ctx.newPage(); const bp = await ctx.newPage();
    await open(a, base, "needs-you", "light"); await open(bp, base, "needs-you", "light", "&focus=run_a1b2c3d4e5f6:mac.clean");
    await a.waitForTimeout(600);
    const allow = a.getByRole("button", { name: /^Allow( once)?$/ }).last();
    if (!(await allow.count())) return "no Allow button";
    await allow.click(); await a.waitForTimeout(1800); await bp.waitForTimeout(400);
  }),
  "reduced-motion": (b, base) => record(b, base, "reduced-motion", "1440x900", "light", async (ctx) => {
    const p = await ctx.newPage(); await open(p, base, "running", "light");
    const row = p.getByRole("treeitem", { name: /Run the UI tests/ }).first();
    if (!(await row.count())) return "no treeitem yet";
    await row.click(); await p.waitForTimeout(1200); await p.goBack(); await p.waitForTimeout(1000);
    const parent = p.getByRole("treeitem", { name: /Build and test on the Mac mini/ }).first();
    await parent.focus(); await p.keyboard.press("ArrowLeft"); await p.waitForTimeout(700); await p.keyboard.press("ArrowRight"); await p.waitForTimeout(700);
  }, { reducedMotion: "reduce" }),
};
async function recordings(base, names) {
  mkdirSync(path.join(OUT, "rec"), { recursive: true });
  const browser = await chromium.launch();
  const t0 = Date.now();
  try { await Promise.all(names.map((n) => RECS[n](browser, base))); } finally { await browser.close(); }
  note(`${names.length} recordings in ${((Date.now() - t0) / 1000).toFixed(1)} s → ${path.join(OUT, "rec")}`);
}

await withServer(async (base) => {
  const t0 = Date.now();
  if (mode === "all" || mode === "shots") await shots(base, pick(args[1], SCENES), pick(args[2], Object.keys(SIZES)), (args[3] ?? "both") === "both" ? ["light", "dark"] : [args[3]]);
  if (mode === "all" || mode === "rtl") await shots(base, pick(mode === "rtl" ? args[1] : null, SCENES), ["390x844", "1440x900"], ["light", "dark"], { dir: path.join(OUT, "ar"), q: "&lang=ar", variants: false });
  // The composer aimed at a helper (placeholder, chip, hint) at every width: run once per engine (TEAM_BROWSER=webkit).
  if (mode === "composer") await shots(base, ["helper-composer", "helper-chat", "helper-asks", "helper-done", "unavailable", "long-names"], pick(args[1], ["1440x900", "1024x768", "820x1180", "390x844", "375x667", "360x640"]), ["light"], { dir: path.join(OUT, "composer"), q: "", variants: false });
  if (mode === "all" || mode === "rec") await recordings(base, pick(mode === "rec" ? args[1] : null, Object.keys(RECS)));
  note(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  writeFileSync(path.join(OUT, "shots.log"), log.join("\n") + "\n");
});
