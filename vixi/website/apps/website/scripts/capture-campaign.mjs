#!/usr/bin/env node
/**
 * Campaign assets for the Vixi AI launch: demo films, the hero sizzle, the feature reel and App Store screenshots.
 *
 * Needs a running site (production build, English) that serves the temporary capture route
 * `app/(capture)/capture/[id]` + `app/(capture)/layout.tsx` (kept out of git; it mounts the real demo components):
 *   NEXT_DIST_DIR=.next-campaign pnpm exec next build && NEXT_DIST_DIR=.next-campaign pnpm exec next start -p 3340
 *   node scripts/capture-campaign.mjs [films|edu|sizzle|reel|screens|deliver|all] [--ids=code,email]
 *
 * Films are rendered frame by frame, not recorded in real time. Playwright's fake clock drives the components'
 * own timers (requestAnimationFrame, performance.now, setTimeout) 1/30 s per frame, every CSS animation and
 * transition is paused and pinned to the same virtual time, then the frame is screenshotted. Output is perfectly
 * smooth 30 fps regardless of machine speed. Renders run one at a time. Masters (CRF 10) go to the scratch dir;
 * deliverables are re-encoded to H.264 (≤ 6 MB, BT.709 TV range) with a .webp poster of the finished frame.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(here, "..");
const BASE = process.env.CAPTURE_URL ?? "http://localhost:3340";
const VIDEO = path.join(SITE, "public/brand/press/video");
const STORE = path.join(SITE, "public/brand/press/app-store");
const WORK = process.env.CAPTURE_WORK ?? path.join(os.tmpdir(), "tavix-campaign");
const FPS = 30;
const MAX_BYTES = 6 * 1024 * 1024;
const HOLD = 3200; // scenes/types.ts: calm hold after `done` (the films' last 3.2 s)
const TAIL = 1500; // stop 1.5 s before the loop point: the finished state is held ~1.7 s

const DEMO_IDS = ["code", "email", "calendar", "slack", "travel", "payments", "memory", "devices", "github", "ideas", "shopping"];
const DARK_IDS = ["code", "payments"];
const CODE_EXTRA = ["code-codex", "code-compare"]; // the code demo's other two takes (16:9)
const EDU_IDS = ["edu-study", "edu-essay", "edu-grading", "edu-exam"];
const SIZZLE = ["travel", "email", "calendar", "code", "payments", "memory"];
const SCREENS = ["say-it-once", "approve", "book", "connect", "ideas", "code"];
const STORE_SIZES = [{ w: 1290, h: 2796, vw: 430, vh: 932 }, { w: 1242, h: 2688, vw: 414, vh: 896 }];
/** Sizzle cut per demo: [start, end] in ms relative to the film's `done` moment (duration - HOLD). */
const SIZZLE_CUT = { travel: [-3800, 400], email: [-3800, 400], calendar: [-3800, 400], code: [-3800, 400], payments: [-4000, 200], memory: [-3800, 400] };

const W169 = { vw: 1440, vh: 810, dpr: 4 / 3 };
const W916 = { vw: 540, vh: 960, dpr: 2 };
const REEL916 = { vw: 720, vh: 1280, dpr: 1.5 };

const args = process.argv.slice(2);
const what = args.find((a) => !a.startsWith("--")) ?? "all";
const onlyIds = args.find((a) => a.startsWith("--ids="))?.slice(6).split(",");
for (const d of [VIDEO, STORE, WORK]) fs.mkdirSync(d, { recursive: true });

const HIDE = `nextjs-portal,[data-nextjs-toast],[data-next-badge-root]{display:none!important}*{cursor:none!important}`;

async function openPage(browser, { vw, vh, dpr, theme = "light" }, url, { clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr, colorScheme: theme, reducedMotion: "no-preference", locale: "en-US" });
  await ctx.addInitScript((th) => { try { localStorage.setItem("hermes:theme", th); } catch {} }, theme);
  const page = await ctx.newPage();
  if (clock) await page.clock.install();
  await page.goto(url, { waitUntil: "networkidle", timeout: 120_000 });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
  await page.addStyleTag({ content: HIDE });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    window.__am = new Map();
    window.__pin = async (v) => {
      // Play/pause buttons are UI chrome, not part of the film.
      for (const b of document.querySelectorAll("button[aria-label]")) if (/^(pause|play)\b/i.test(b.getAttribute("aria-label"))) b.style.visibility = "hidden";
      const m = window.__am;
      for (const a of document.getAnimations()) {
        if (!m.has(a)) m.set(a, v);
        a.pause();
        a.currentTime = v - m.get(a);
      }
      const imgs = [...document.images].filter((i) => !i.complete);
      await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
    };
    window.__frame = async (v) => { await window.__seek(v); await window.__pin(v); };
  });
  return { ctx, page };
}

function ffmpegSink(out, w, h) {
  const p = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
    "-vf", `scale=${w}:${h}:flags=lanczos:in_range=pc:out_range=tv,format=yuv420p`, "-c:v", "libx264", "-preset", "slow", "-crf", "10", "-r", String(FPS), out], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((res, rej) => p.on("close", (c) => (c === 0 ? res() : rej(new Error(`ffmpeg ${c} ${out}`)))));
  return { write: (buf) => new Promise((res) => (p.stdin.write(buf) ? res() : p.stdin.once("drain", res))), end: () => { p.stdin.end(); return done; } };
}

async function shoot(ctx, page, out, w, h, n, step) {
  const cdp = await ctx.newCDPSession(page);
  const sink = ffmpegSink(out, w, h);
  for (let i = 0; i <= n; i++) {
    await step(i);
    if (process.env.CAP_DEBUG && i % 120 === 0) console.log(`  frame ${i}/${n}`);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 96, captureBeyondViewport: false });
    await sink.write(Buffer.from(data, "base64"));
  }
  await sink.end();
}

/** A card: a pure function of t (window.__seek), frames 0..duration. */
async function renderCard(browser, { url, size, out, w, h }) {
  const { ctx, page } = await openPage(browser, size, url);
  const duration = await page.evaluate(() => window.__duration);
  await page.waitForTimeout(500);
  await shoot(ctx, page, out, w, h, Math.round((duration / 1000) * FPS), (i) => page.evaluate((x) => window.__frame(x), (i * 1000) / FPS));
  await ctx.close();
}

/**
 * A live component film on the fake clock. range(duration, start) → [t0, t1] in film time (ms since mount; for the
 * code demo's Codex/Compare takes, since the click that starts the take at `start`). `click`: a selector to click
 * (no pointer, so nothing hovers) right after mounting.
 */
async function renderFilm(browser, { url, size, theme = "light", out, w, h, range, click }) {
  const { ctx, page } = await openPage(browser, { ...size, theme }, url, { clock: true });
  const duration = await page.evaluate(() => window.__duration);
  const start = await page.evaluate(() => window.__start ?? 0);
  const pace = (await page.evaluate(() => window.__pace)) ?? 1; // film clock runs pace x slower than script time
  const [t0, t1] = range(duration, start).map((x) => x * pace);
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 100);
  // Warm-up: play the whole film once, fast, so every image is fetched and decoded; then remount fresh.
  await page.evaluate(() => window.__mount(true));
  await page.waitForTimeout(400);
  if (click) { await page.evaluate((s) => document.querySelector(s)?.click(), click); await page.clock.runFor(500); }
  for (let v = 0; v < duration * pace; v += 1000) await page.clock.runFor(1000);
  await page.evaluate(() => Promise.race([Promise.all([...document.images].map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 8000))]));
  await page.evaluate(() => window.__mount(false));
  await page.clock.runFor(100);
  await page.evaluate(() => window.__mount(true));
  await page.waitForTimeout(400); // real time: IntersectionObserver and effects settle while the clock stands still
  await page.clock.runFor(34);
  if (click) { await page.evaluate((s) => document.querySelector(s)?.click(), click); await page.clock.runFor(16); }
  if (t0 > 0) await page.clock.runFor(t0);
  await page.evaluate(() => {
    for (const a of document.getAnimations()) { try { if (a.effect?.getComputedTiming().endTime !== Infinity) a.finish(); } catch {} }
    window.__am = new Map();
  });
  const n = Math.floor(((t1 - t0) / 1000) * FPS);
  let elapsed = 0;
  await shoot(ctx, page, out, w, h, n, async (i) => {
    const target = Math.round((i * 1000) / FPS);
    if (target > elapsed) { await page.clock.runFor(target - elapsed); elapsed = target; }
    await page.evaluate((x) => window.__pin(x), target);
  });
  await ctx.close();
  return { duration, start, t0, t1 };
}

/** Re-encode a master to a deliverable under 6 MB (+ webp poster of the last frame). */
function deliver(master, out, { poster = true } = {}) {
  for (const crf of [14, 16, 18, 20, 22, 24, 26, 28]) {
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", master, "-an", "-vf", "scale=in_range=auto:out_range=tv,format=yuv420p", "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-preset", "slow", "-crf", String(crf), "-profile:v", "high", "-pix_fmt", "yuv420p", "-r", String(FPS), "-movflags", "+faststart", out]);
    if (fs.statSync(out).size <= MAX_BYTES) break;
  }
  if (poster) {
    const png = master.replace(/\.mp4$/, ".poster.png");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-sseof", "-0.2", "-i", master, "-frames:v", "1", "-update", "1", png]);
    execFileSync("cwebp", ["-quiet", "-q", "88", png, "-o", out.replace(/\.mp4$/, ".webp")]);
  }
  console.log(`  ${path.relative(SITE, out)}  ${(fs.statSync(out).size / 1048576).toFixed(2)} MB`);
}

const fullRange = (d, start) => [0, d - start - TAIL];
const MODE_CLICK = { "code-codex": '[data-demo="code"] button[data-mode="codex"]', "code-compare": '[data-demo="code"] button[data-mode="compare"]' };

async function film(browser, { id, v, theme = "light", name }) {
  const master = path.join(WORK, `${name}.master.mp4`);
  const size = v === "window" ? W169 : W916;
  const [w, h] = v === "window" ? [1920, 1080] : [1080, 1920];
  console.log(`render ${name}`);
  const r = await renderFilm(browser, { url: `${BASE}/capture/${id}?v=${v}`, size, theme, out: master, w, h, range: fullRange, click: MODE_CLICK[id] });
  fs.writeFileSync(master + ".json", JSON.stringify(r));
  deliver(master, path.join(VIDEO, `${name}.mp4`));
}

async function films(browser) {
  for (const id of onlyIds ?? DEMO_IDS) {
    await film(browser, { id, v: "window", name: `demo-${id}-16x9` });
    await film(browser, { id, v: "phone", name: `demo-${id}-9x16` });
    if (DARK_IDS.includes(id)) await film(browser, { id, v: "window", theme: "dark", name: `demo-${id}-16x9-dark` });
  }
  if (!onlyIds) for (const id of CODE_EXTRA) await film(browser, { id, v: "window", name: `demo-${id}-16x9` });
}

async function edu(browser) {
  for (const id of onlyIds ?? EDU_IDS) {
    await film(browser, { id, v: "window", name: `demo-${id}-16x9` });
    await film(browser, { id, v: "phone", name: `demo-${id}-9x16` });
  }
}

async function sizzle(browser) {
  for (const [fmt, size, w, h, v] of [["16x9", W169, 1920, 1080, "window"], ["9x16", W916, 1080, 1920, "phone"]]) {
    const parts = [];
    for (const c of ["open", "close"]) await renderCard(browser, { url: `${BASE}/capture/${c}?v=card`, size, out: path.join(WORK, `card-${c}-${fmt}.mp4`), w, h });
    parts.push(path.join(WORK, `card-open-${fmt}.mp4`));
    for (const id of SIZZLE) {
      const out = path.join(WORK, `cut-${id}-${fmt}.mp4`);
      console.log(`cut ${id} ${fmt}`);
      await renderFilm(browser, { url: `${BASE}/capture/${id}?v=${v}`, size, out, w, h, range: (d) => [d - HOLD + SIZZLE_CUT[id][0], d - HOLD + SIZZLE_CUT[id][1]] });
      parts.push(out);
    }
    parts.push(path.join(WORK, `card-close-${fmt}.mp4`));
    // Crossfade chain (0.5 s, plain dissolve).
    const X = 0.5;
    const lens = parts.map((p) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]).toString()));
    let filter = "";
    let acc = lens[0];
    let prev = "[0:v]";
    for (let i = 1; i < parts.length; i++) {
      const lbl = i === parts.length - 1 ? "[vout]" : `[x${i}]`;
      filter += `${prev}[${i}:v]xfade=transition=fade:duration=${X}:offset=${(acc - X).toFixed(3)}${lbl};`;
      acc += lens[i] - X;
      prev = lbl;
    }
    const master = path.join(WORK, `tavix-sizzle-${fmt}.master.mp4`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...parts.flatMap((p) => ["-i", p]), "-filter_complex", filter.replace(/;$/, ""), "-map", "[vout]",
      "-c:v", "libx264", "-preset", "slow", "-crf", "10", "-pix_fmt", "yuv420p", "-r", String(FPS), master]);
    console.log(`sizzle ${fmt}: ${acc.toFixed(1)} s`);
    deliver(master, path.join(VIDEO, `tavix-sizzle-${fmt}.mp4`));
  }
}

async function reels(browser) {
  for (const [fmt, size, w, h, v] of [["9x16", REEL916, 1080, 1920, "reel-tall"], ["16x9", W169, 1920, 1080, "reel"]]) {
    const master = path.join(WORK, `tavix-feature-reel-${fmt}.master.mp4`);
    console.log(`render feature reel ${fmt}`);
    await renderFilm(browser, { url: `${BASE}/capture/hero?v=${v}`, size, out: master, w, h, range: (d) => [0, d - 120] });
    deliver(master, path.join(VIDEO, `tavix-feature-reel-${fmt}.mp4`));
  }
}

async function screens(browser) {
  for (const [i, sid] of SCREENS.entries()) {
    for (const s of STORE_SIZES) {
      const { ctx, page } = await openPage(browser, { vw: s.vw, vh: s.vh, dpr: s.w / s.vw }, `${BASE}/capture/${sid}?v=screen`);
      await page.evaluate(() => Promise.all([...document.images].map((im) => im.decode().catch(() => {}))));
      await page.waitForTimeout(800);
      const out = path.join(STORE, `screen-${i + 1}-${sid}-${s.w}x${s.h}.png`);
      await page.screenshot({ path: out, animations: "disabled", caret: "hide" });
      await ctx.close();
      console.log(`  ${path.relative(SITE, out)}`);
    }
  }
}

const browser = await chromium.launch();
try {
  if (what === "films" || what === "all") await films(browser);
  if (what === "edu" || what === "all") await edu(browser);
  if (what === "sizzle" || what === "all") await sizzle(browser);
  if (what === "reel" || what === "all") await reels(browser);
  if (what === "screens" || what === "all") await screens(browser);
  if (what === "deliver") {
    // Re-encode the deliverables from existing masters (no re-render).
    for (const f of fs.readdirSync(WORK).filter((x) => x.endsWith(".master.mp4"))) deliver(path.join(WORK, f), path.join(VIDEO, f.replace(".master", "")));
  }
} finally {
  await browser.close();
}
