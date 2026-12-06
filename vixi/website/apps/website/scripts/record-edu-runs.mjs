#!/usr/bin/env node
/**
 * Records the "See how it works" runs for the education pages (docs/brand/EDU-RUNS.md) from the REAL Vixi AI web app,
 * running against the mock API, then edits and encodes them into public/edu/runs/<id>.{webm,mp4,jpg,vtt}.
 *
 * v1 is chat-first and personal: every run happens in the chat (cards and overlays), with no Learn tab, study-set
 * pages, classes or rosters. Build the app first with its own dist dir (EDU_APP_DIR, default: this checkout):
 *   cd apps/website && NEXT_DIST_DIR=.next-rec pnpm build && git checkout tsconfig.json
 *
 * Usage:
 *   node scripts/record-edu-runs.mjs [--serve] [--runs hub-overview,student-study,teacher-grading] [--record-only|--encode-only]
 *
 *   --serve   start the mock API + the standalone build on the REC_* ports and stop them (by PID) at the end.
 *             Without it the servers must already run at REC_BASE_URL / REC_API_URL / REC_EDGE_URL.
 *
 * Env: EDU_APP_DIR (default: the checkout this script is in), REC_PORT 3580, REC_API_PORT 4580, REC_EDGE_PORT 4581,
 *      NEXT_DIST_DIR (.next-rec), REC_WORK (raw videos + edit lists; default os.tmpdir()/edu-runs).
 *
 * How a run is made: Playwright records the whole session at 1440×900 (light theme, an injected cursor since headless
 * video has none, human pacing: eased mouse moves, typing with delays). Each step is logged as a kept segment; the
 * waits between steps (page loads, model replies) are cut. ffmpeg joins the segments with short cross-fades,
 * cross-fades the last 0.5 s into the first frame so the loop is seamless, and encodes VP9 + H.264 (no audio) under
 * 1.5 MB, a poster ≤ 150 KB, and WebVTT step captions.
 *
 * The runs:
 * - hub-overview (new student): attach a lecture PDF → "make flashcards and a quiz" → deck + quiz cards → Study
 *   overlay (flip, rate) → a wrong quiz answer explained with its page. The mock agent hands attachments to its files
 *   scenario, so the recorder answers that one turn itself with a deck and a quiz it made through the real study API.
 * - student-study (seeded student): graph y = a sin(bx) and drag a slider → "quiz me" → quiz card → the due-cards
 *   chip → review overlay.
 * - teacher-grading (new teacher): attach one combined scan → "grade these with my rubric" → the batch card → Review
 *   overlay with pins → toggle a rubric item → approve → Export CSV. The mock grader draws its own placeholder pages,
 *   so the recorder shows handwritten worksheets whose slips match the deductions Vixi made (pins sit on real slips).
 */
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = join(HERE, "..");
const OUT = join(SITE, "public/edu/runs");
const APP = process.env.EDU_APP_DIR ?? join(SITE, "../..");
const PORT = Number(process.env.REC_PORT ?? 3580), API_PORT = Number(process.env.REC_API_PORT ?? 4580), EDGE_PORT = Number(process.env.REC_EDGE_PORT ?? 4581);
const BASE = process.env.REC_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const API = process.env.REC_API_URL ?? `http://127.0.0.1:${API_PORT}`;
const WORK = process.env.REC_WORK ?? join(tmpdir(), "edu-runs");
const W = 1440, H = 900, FPS = 30, XF = 0.3, LOOP_XF = 0.5, MAX_BYTES = 1.5 * 1024 * 1024, POSTER_MAX = 150 * 1024;

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const RUNS = opt("--runs", "hub-overview,student-study,teacher-grading").split(",");

const { chromium } = await import(join(APP, "node_modules/playwright/index.mjs"));
mkdirSync(WORK, { recursive: true });
mkdirSync(OUT, { recursive: true });

// ── servers (only with --serve; killed by PID) ──
const started = [];
async function waitFor(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if ((await fetch(url)).ok) return; } catch { /* not yet */ } await sleep(300); }
  throw new Error(`timeout waiting for ${url}`);
}
async function serve() {
  const env = { ...process.env, HERMES_WEB_URL: BASE };
  const mock = spawn(process.execPath, ["--import", "tsx", "src/cli.ts"], {
    cwd: join(APP, "packages/mock-api"), stdio: "ignore",
    env: { ...env, MOCK_API_PORT: String(API_PORT), MOCK_EDGE_PORT: String(EDGE_PORT), MOCK_PROVISION_MS: "2500", MOCK_WAKE_MS: "2000", MOCK_CHUNK_MS: "25" },
  });
  started.push(mock);
  const web = spawn(process.execPath, ["scripts/serve-standalone.mjs"], {
    cwd: join(APP, "apps/website"), stdio: "ignore",
    env: { ...env, NEXT_DIST_DIR: process.env.NEXT_DIST_DIR ?? ".next-rec", PORT: String(PORT), HOSTNAME: "127.0.0.1", HERMES_API_URL: API, HERMES_EDGE_URL: `http://127.0.0.1:${EDGE_PORT}` },
  });
  started.push(web);
  await waitFor(`${API}/healthz`);
  await waitFor(`${BASE}/config.json`);
}
function stopServers() { for (const p of started) { try { process.kill(p.pid, "SIGTERM"); } catch { /* gone */ } } }
process.on("exit", stopServers);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── injected cursor (headless video has none) + quiet chrome ──
const CURSOR_INIT = `(() => {
  const KEY = "__rec_cursor";
  const boot = () => {
    if (document.getElementById(KEY)) return;
    const st = document.createElement("style");
    st.textContent = "html{scrollbar-width:none}::-webkit-scrollbar{display:none}" +
      "#" + KEY + "{position:fixed;left:0;top:0;width:26px;height:26px;z-index:2147483647;pointer-events:none;transform:translate(-100px,-100px);will-change:transform}" +
      "#" + KEY + " svg{display:block;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.35))}" +
      ".__rec_ring{position:fixed;z-index:2147483646;pointer-events:none;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;" +
      "border:2.5px solid rgba(99,102,241,.85);background:rgba(99,102,241,.16);animation:__rec_ring .45s ease-out forwards}" +
      "@keyframes __rec_ring{from{transform:scale(.35);opacity:1}to{transform:scale(1.25);opacity:0}}";
    document.documentElement.appendChild(st);
    const c = document.createElement("div");
    c.id = KEY;
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M5 2.5v18.2l4.6-4.3 3 6.9 3.1-1.4-3-6.8h6.4z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    let p = null; try { p = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch {}
    const put = (x, y) => { c.style.transform = "translate(" + (x - 5) + "px," + (y - 2.5) + "px)"; };
    if (p) put(p.x, p.y);
    addEventListener("mousemove", (e) => { put(e.clientX, e.clientY); try { sessionStorage.setItem(KEY, JSON.stringify({ x: e.clientX, y: e.clientY })); } catch {} }, true);
    addEventListener("mousedown", (e) => {
      const r = document.createElement("div"); r.className = "__rec_ring"; r.style.left = e.clientX + "px"; r.style.top = e.clientY + "px";
      document.documentElement.appendChild(r); setTimeout(() => r.remove(), 500);
    }, true);
  };
  try { localStorage.setItem("hermes:theme", "light"); } catch {}
  if (document.documentElement) boot(); else addEventListener("DOMContentLoaded", boot);
  addEventListener("DOMContentLoaded", boot);
})();`;

/** A recording session: eased mouse, clicks, typing, and the kept-segment log. */
function director(page, t0) {
  const pos = { x: W * 0.62, y: H * 0.55 };
  const segs = [];
  let cur = null;
  const now = () => (Date.now() - t0) / 1000;
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  async function glide(x, y, ms) {
    const d = Math.hypot(x - pos.x, y - pos.y);
    const dur = ms ?? Math.min(750, Math.max(280, d * 0.6));
    const sx = pos.x, sy = pos.y;
    // a slight arc, like a hand; time-based, so a busy page doesn't slow the hand down
    const bend = Math.min(40, d * 0.08) * (sx < x ? 1 : -1);
    const t0 = Date.now();
    for (;;) {
      const f = Math.min(1, (Date.now() - t0) / dur), t = ease(f);
      await page.mouse.move(sx + (x - sx) * t, sy + (y - sy) * t - Math.sin(Math.PI * t) * bend);
      if (f >= 1) break;
      await sleep(14);
    }
    pos.x = x; pos.y = y;
  }
  async function center(loc, dx = 0.5, dy = 0.5) {
    await loc.scrollIntoViewIfNeeded();
    const b = await loc.boundingBox();
    if (!b) throw new Error("no box for locator " + loc);
    return { x: b.x + b.width * dx, y: b.y + b.height * dy };
  }
  return {
    segs, now, pos,
    glide,
    async to(loc, o = {}) { const c = await center(loc, o.dx, o.dy); await glide(c.x, c.y, o.ms); return c; },
    async click(loc, o = {}) {
      if (process.env.REC_DEBUG) console.log("  click", now().toFixed(2), String(loc).slice(0, 90));
      await this.to(loc, o);
      await sleep(o.hover ?? 140);
      await page.mouse.down(); await sleep(70); await page.mouse.up();
      await sleep(o.after ?? 180);
    },
    async type(text, delay = 38) { for (const ch of text) { await page.keyboard.type(ch); await sleep(delay * (0.6 + Math.random() * 0.8)); } },
    async drag(loc, fromFrac, toFrac, ms = 1300) {
      await loc.scrollIntoViewIfNeeded();
      const b = await loc.boundingBox();
      const y = b.y + b.height / 2, x0 = b.x + 8 + (b.width - 16) * fromFrac, x1 = b.x + 8 + (b.width - 16) * toFrac;
      await glide(x0, y);
      await sleep(150);
      await page.mouse.down();
      const t0 = Date.now();
      for (;;) {
        const f = Math.min(1, (Date.now() - t0) / ms), t = ease(f);
        pos.x = x0 + (x1 - x0) * t;
        await page.mouse.move(pos.x, y);
        if (f >= 1) break;
        await sleep(30);
      }
      await sleep(120);
      await page.mouse.up();
    },
    /** A kept segment: everything between steps is cut. pre/post pad (s); hold = still time at the end (s). */
    async step(caption, fn, o = {}) {
      cur = { caption, start: Math.max(0, now() - (o.pre ?? 0.15)), speed: o.speed ?? 1 };
      await fn();
      await sleep((o.hold ?? 0.5) * 1000);
      segs.push({ ...cur, end: now() });
      cur = null;
    },
    /** Waits inside a step (a reply, a save): keeps the first `lead` s and the last `tail` s of the wait, cuts the rest. */
    async gap(fn, lead = 0.35, tail = 0.3, slack = 0.4) {
      const t1 = now();
      const r = await fn();
      const t2 = now();
      if (cur && t2 - t1 > lead + tail + slack) { segs.push({ ...cur, end: t1 + lead }); cur = { ...cur, start: t2 - tail, cont: true }; }
      return r;
    },
  };
}

// ── API helpers (as the signed-in browser user) ──
async function token(page) {
  return page.evaluate(async () => new Promise((resolve) => {
    const req = indexedDB.open("hermes", 1);
    req.onsuccess = () => {
      try {
        const g = req.result.transaction("kv", "readonly").objectStore("kv").get("hermes.tokens");
        g.onsuccess = () => resolve(g.result ? JSON.parse(g.result).accessToken : "");
        g.onerror = () => resolve("");
      } catch { resolve(""); }
    };
    req.onerror = () => resolve("");
  }));
}
async function api(tok, method, path, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

async function signIn(browser, email, password, next) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  await ctx.addInitScript(CURSOR_INIT);
  const p = await ctx.newPage();
  await p.goto(`${BASE}/signin?next=${encodeURIComponent(next)}`);
  await p.getByLabel("Email").fill(email);
  await p.getByLabel("Password").fill(password);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.waitForURL((u) => u.pathname === next, { timeout: 60_000 });
  await p.getByLabel("Message Vixi").waitFor({ timeout: 60_000 });
  return { ctx, page: p };
}
/** A new account from the education sign-up (`?for=student|teacher`), landing in the chat with the role's chips. */
async function signUp(browser, name, email, password, role) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  await ctx.addInitScript(CURSOR_INIT);
  const p = await ctx.newPage();
  await p.goto(`${BASE}/signup?for=${role}`);
  await p.getByLabel("Name").fill(name);
  await p.getByLabel("Email").fill(email);
  await p.getByLabel("Password").fill(password);
  await p.getByRole("button", { name: "Create my Vixi" }).click();
  await p.getByLabel("Message Vixi").waitFor({ timeout: 60_000 });
  return { ctx, page: p };
}

/** A context that records video, with the setup context's sign-in (localStorage + IndexedDB tokens). */
async function recordingContext(browser, setup, id) {
  const state = await setup.ctx.storageState({ indexedDB: true });
  const dir = join(WORK, `video-${id}`);
  mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, acceptDownloads: true, storageState: state, recordVideo: { dir, size: { width: W, height: H } } });
  await ctx.addInitScript(CURSOR_INIT);
  return ctx;
}
async function finish(id, ctx, page, d) {
  const video = page.video();
  await ctx.close();
  const src = await video.path();
  const raw = join(WORK, `${id}.raw.webm`);
  if (existsSync(raw)) unlinkSync(raw);
  renameSync(src, raw);
  writeFileSync(join(WORK, `${id}.json`), JSON.stringify({ segs: d.segs }, null, 2));
  console.log(`[${id}] raw ${raw}`, d.segs.map((s) => `${s.caption} ${s.start.toFixed(1)}–${s.end.toFixed(1)}`).join(" | "));
}

// ── assets: a lecture PDF and scanned worksheet pages, rendered by the browser ──
async function lecturePdf(browser) {
  // Lecture slides exported as a PDF (16:9 pages), so a citation's "p. 4" is slide 4.
  const p = await browser.newPage();
  const slide = (n, h, body) => `<section style="page-break-after:always;width:13.333in;height:7.5in;padding:.6in .8in;box-sizing:border-box;position:relative;background:linear-gradient(135deg,#f7faf5,#eef5ea);font:26px/1.45 system-ui;color:#1d2a1f">
    <div style="position:absolute;top:0;left:0;right:0;height:.18in;background:#3f7d4e"></div>
    <h1 style="font:700 46px system-ui;margin:.3in 0 .35in;color:#2d5a38">${h}</h1>${body}
    <div style="position:absolute;bottom:.35in;left:.8in;right:.8in;display:flex;justify-content:space-between;font:16px system-ui;color:#6b7a6e"><span>BIO 101 · Lecture 7</span><span>${n}</span></div></section>`;
  await p.setContent(`<html><body style="margin:0">${[
    slide(1, "Lecture 7: Photosynthesis", "<p>How plants turn light, water and carbon dioxide into sugar and oxygen.</p>"),
    slide(2, "The overall equation", "<p style='font-size:34px'>6CO₂ + 6H₂O + light → C₆H₁₂O₆ + 6O₂</p>"),
    slide(3, "Chloroplasts", "<ul><li>Thylakoid membranes hold chlorophyll</li><li>The stroma is the fluid around them</li></ul>"),
    slide(4, "Light-dependent reactions", "<ul><li>The light-dependent reactions take place in the thylakoid membranes.</li><li>Water is split and O₂ is released</li><li>Energy is stored as ATP and NADPH</li></ul>"),
    slide(5, "The Calvin cycle", "<ul><li>In the stroma, RuBisCO fixes CO₂ to RuBP.</li><li>ATP and NADPH from the light reactions power the cycle</li></ul>"),
    slide(6, "Limiting factors", "<ul><li>Light intensity</li><li>CO₂ concentration</li><li>Temperature</li></ul>"),
  ].join("")}</body></html>`);
  const pdf = await p.pdf({ width: "13.333in", height: "7.5in", printBackground: true });
  await p.close();
  return pdf;
}

/** The mock's grading batch: one combined scan is split into these three students (packages/mock-api BATCH_NAMES). */
const BATCH = ["Ava Chen", "Liam Patel", "Sofia Garcia"];
/**
 * Handwritten "Linear Equations Worksheet" pages laid out on the mock's answer regions (Q1 12–36 %, Q2 39–65 %,
 * Q3 67–96 % of the page). `slips[questionId]` = the rubric items Vixi applied there; the work drawn matches them
 * (`both` on Q1/Q2: the page fits both deductions, so toggling the other one on is right too).
 */
async function worksheetJpgs(browser, people) {
  const p = await browser.newPage({ viewport: { width: 850, height: 1100 } });
  const fonts = ["Bradley Hand", "Noteworthy", "Chalkboard SE"];
  const out = [];
  for (let i = 0; i < people.length; i++) {
    const { name, slips = {}, both } = people[i];
    const has = (q, l) => (slips[q] ?? []).includes(l);
    const q1 = has("w1", "No work shown") ? ["", "x = 5"]
      : has("w1", "Arithmetic error") || has("w1", "Wrong final answer") ? ["3x + 5 = 20", "3x = 20 + 5", "3x = 25", "x = 8.3"]
      : ["3x + 5 = 20", "3x = 20 − 5", "3x = 15", "x = 5"];
    const slope = has("w2", "Wrong slope") || both === "w2", icpt = has("w2", "Wrong intercept (sign)") || both === "w2";
    const q2 = [`slope = ${slope ? "1/2" : "2"},  y-int = ${icpt ? "1" : "−1"}`];
    const credits = slips.w3;
    const okEq = !credits || credits.includes("Correct equation set up"), okSol = !credits || credits.includes("Correct solution"), okCtx = !credits || credits.includes("Answer in context (texts)");
    const q3 = [okEq ? "C = 15 + 0.10t" : "C = 15t + 0.10", okEq ? "27 = 15 + 0.10t" : "27 = 15t + 0.10", okSol ? `12 = 0.10t → t = 120${okCtx ? " texts" : ""}` : `t = 1.2${okCtx ? " texts" : ""}`];
    const f = fonts[i % fonts.length], tilt = (i % 2 ? -0.35 : 0.3);
    const hw = (t, top, left, size = 30) => t ? `<div style="position:absolute;top:${top}px;left:${left}px;font:${size}px '${f}',cursive;color:#2b3a67;transform:rotate(${tilt}deg)">${t}</div>` : "";
    const lines = (top, n) => Array.from({ length: n }, (_, k) => `<div style="position:absolute;left:50px;right:50px;top:${top + 56 * (k + 1)}px;border-top:1px solid #d5d9e3"></div>`).join("");
    const work = (list, top) => list.map((t, k) => hw(t, top + 56 * k + 12, 90)).join("");
    await p.setContent(`<html><body style="margin:0;background:#f4f2ec">
      <div style="position:relative;width:850px;height:1100px;background:linear-gradient(180deg,#faf9f5,#f3f1ea);font-family:Helvetica,Arial,sans-serif;color:#222;overflow:hidden">
        <div style="position:absolute;left:50px;top:36px;width:330px;height:62px;border:2px solid #555;border-radius:4px"><span style="position:absolute;left:8px;top:4px;font-size:12px;color:#666">Name</span></div>
        ${hw(name, 54, 70, 32)}
        <div style="position:absolute;right:50px;top:42px;text-align:right"><div style="font-weight:700;font-size:20px">Linear Equations Worksheet</div><div style="font-size:14px;color:#555">Algebra 1 · Unit 2</div></div>
        <div style="position:absolute;left:50px;top:142px;font-size:17px"><b>1.</b> Solve 3x + 5 = 20. Show your work. <span style="color:#777">(5 pts)</span></div>
        ${lines(160, 4)}${work(q1, 160)}
        <div style="position:absolute;left:50px;top:442px;font-size:17px"><b>2.</b> For y = 2x − 1, give the slope and the y-intercept. <span style="color:#777">(4 pts)</span></div>
        ${lines(460, 3)}${work(q2, 476)}
        <div style="position:absolute;left:50px;top:748px;font-size:17px;width:750px"><b>3.</b> A phone plan costs $15 plus $0.10 per text. Write an equation and find how many texts cost $27. <span style="color:#777">(6 pts)</span></div>
        ${lines(800, 4)}${work(q3, 800)}
      </div></body></html>`);
    await p.evaluate(() => document.fonts.ready);
    out.push(await p.screenshot({ type: "jpeg", quality: 78 }));
  }
  await p.close();
  return out;
}
/** One combined scan (a PDF page per worksheet), like a copier's scan-to-PDF. */
async function scanPdf(browser, jpgs) {
  const p = await browser.newPage();
  await p.setContent(`<html><body style="margin:0">${jpgs.map((j) => `<img src="data:image/jpeg;base64,${j.toString("base64")}" style="display:block;width:8.5in;height:11in;page-break-after:always">`).join("")}</body></html>`);
  const pdf = await p.pdf({ width: "8.5in", height: "11in", printBackground: true });
  await p.close();
  return pdf;
}

// ── runs ──
/** Streams one assistant turn the way the edge does (tool chips, then the text), for a turn the mock agent can't make. */
function sseTurn(tools, text) {
  const run = "run_rec" + Date.now().toString(36);
  const ev = (e, d) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
  return [ev("run.started", { run_id: run, session_id: "" }),
    ...tools.flatMap((t) => [ev("tool.started", { run_id: run, tool_name: t, preview: `${t}(…)` }), ev("tool.completed", { run_id: run, tool_name: t, duration_s: 0.4 })]),
    ev("message.started", { message: { id: "msg_" + run, role: "assistant" } }),
    ...(text.match(/[\s\S]{1,12}/g) ?? []).map((p) => ev("assistant.delta", { run_id: run, delta: p })),
    ev("assistant.completed", { content: text, completed: true }), ev("run.completed", { run_id: run, final_response: text }), ev("done", { run_id: run })].join("");
}
const SSE_HEADERS = { "content-type": "text/event-stream", "cache-control": "no-cache", "access-control-allow-origin": "*" };

/** Picks a file through the composer's "+" menu (or a suggestion chip) with the visible cursor. */
async function attach(page, d, opener, files) {
  const chooser = page.waitForEvent("filechooser");
  await opener();
  await (await chooser).setFiles(files);
  await d.gap(() => page.locator('[data-testid="attachment"][data-status="done"]').last().waitFor({ timeout: 20_000 }));
}

async function hubOverview(browser) {
  const id = "hub-overview";
  const setup = await signUp(browser, "Jordan Lee", `jordan.${Date.now().toString(36)}@example.test`, "correct-horse-42", "student");
  const tok = await token(setup.page);
  const pdf = await lecturePdf(browser);
  const ctx = await recordingContext(browser, setup, id);
  await setup.ctx.close();

  // The mock agent sends attachments to its files scenario, so this one turn ("make flashcards and a quiz" on the
  // lecture) is answered here: a study set with the lecture as its source, a deck and a quiz with page citations, all
  // made through the real study API, then streamed as one reply with both cards.
  await ctx.route("**/chat/stream", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    if (!/flashcards and a quiz/i.test(body.message ?? "")) return route.continue();
    const set = await api(tok, "POST", "/v1/edu/sets", { title: "BIO 101: Photosynthesis" });
    const src = await api(tok, "POST", `/v1/edu/sets/${set.id}/sources`, { kind: "file", ref: "lecture-7.pdf", title: "Lecture 7 Photosynthesis.pdf" });
    const cite = (page, quote) => ({ sourceId: src.id, page, ...(quote ? { quote } : {}) });
    const deck = await api(tok, "POST", "/v1/edu/decks", { title: "Lecture 7: Photosynthesis", setId: set.id, description: "From your lecture slides.", cards: [
      { front_md: "Where do the light-dependent reactions happen?", back_md: "In the **thylakoid membranes** of the chloroplast.", source: cite(4) },
      { front_md: "What does RuBisCO do?", back_md: "Fixes CO₂ to RuBP at the start of the **Calvin cycle**.", source: cite(5) },
      { front_md: "Overall equation of photosynthesis", back_md: "6CO₂ + 6H₂O + light → C₆H₁₂O₆ + 6O₂", source: cite(2) },
      { front_md: "What is the stroma?", back_md: "The fluid around the thylakoids, where the Calvin cycle runs.", source: cite(3) },
      { front_md: "Name three limiting factors", back_md: "Light intensity, CO₂ concentration, temperature.", source: cite(6) },
      { front_md: "What do the light reactions make for the Calvin cycle?", back_md: "**ATP** and **NADPH**.", source: cite(4) },
    ] });
    const quiz = await api(tok, "POST", "/v1/edu/quizzes", { title: "Lecture 7 check-in", setId: set.id, questions: [
      { id: "l1", kind: "mcq", topic: "Light reactions", points: 1, prompt_md: "Where do the light-dependent reactions take place?",
        choices: [{ id: "a", md: "In the stroma" }, { id: "b", md: "In the thylakoid membranes" }, { id: "c", md: "In the mitochondria" }, { id: "d", md: "In the cell wall" }], answer: "b",
        explanation_md: "The **stroma** is where the Calvin cycle runs. The light-dependent reactions need chlorophyll, which sits in the **thylakoid membranes**.",
        source: cite(4, "The light-dependent reactions take place in the thylakoid membranes.") },
      { id: "l2", kind: "mcq", topic: "Calvin cycle", points: 1, prompt_md: "Which enzyme fixes CO₂ in the Calvin cycle?",
        choices: [{ id: "a", md: "ATP synthase" }, { id: "b", md: "RuBisCO" }, { id: "c", md: "Amylase" }], answer: "b", source: cite(5, "In the stroma, RuBisCO fixes CO₂ to RuBP.") },
      { id: "l3", kind: "truefalse", topic: "Equation", points: 1, prompt_md: "Photosynthesis releases O₂.", answer: true, source: cite(2) },
      { id: "l4", kind: "numeric", topic: "Equation", points: 1, prompt_md: "How many CO₂ molecules make one glucose?", answer: 6, source: cite(2) },
      { id: "l5", kind: "mcq", topic: "Limiting factors", points: 1, prompt_md: "Which is **not** a limiting factor?",
        choices: [{ id: "a", md: "Light intensity" }, { id: "b", md: "CO₂ concentration" }, { id: "c", md: "Soil colour" }], answer: "c", source: cite(6) },
    ] });
    const text = `I read your lecture slides and made ${deck.cards?.length ?? 6} flashcards and a 5-question quiz. Every card and question cites its slide.\n\n[Lecture 7: Photosynthesis](tavix-deck:${deck.id})\n\n[Lecture 7 check-in](tavix-quiz:${quiz.id})`;
    await sleep(900);
    await route.fulfill({ status: 200, headers: SSE_HEADERS, body: sseTurn(["read_file", "make_flashcards", "make_quiz"], text) });
  });

  const page = await ctx.newPage();
  const d = director(page, Date.now());
  const box = page.getByLabel("Message Vixi");
  await page.goto(`${BASE}/app`);
  await box.waitFor();
  await sleep(900);

  await d.step("Attach your lecture PDF", async () => {
    await sleep(400);
    await attach(page, d, async () => {
      await d.click(page.getByTestId("composer-plus"));
      await page.getByTestId("attach-files").waitFor();
      await sleep(250);
      await d.click(page.getByTestId("attach-files"));
    }, [{ name: "Lecture 7 Photosynthesis.pdf", mimeType: "application/pdf", buffer: pdf }]);
    await sleep(300);
    await d.click(box, { dx: 0.4 });
    await d.type("Make flashcards and a quiz from this lecture");
    await sleep(300);
  }, { hold: 0.1, speed: 1.15 });

  await d.step("Flashcards and a quiz, right in the chat", async () => {
    await page.keyboard.press("Enter");
    await d.gap(() => page.getByTestId("deck-card").last().waitFor({ timeout: 20_000 }));
    await d.gap(() => page.getByTestId("quiz-card").last().locator('[data-choice="a"]').waitFor({ timeout: 20_000 }));
    await sleep(600);
    await d.to(page.getByTestId("deck-card").last(), { dx: 0.6, dy: 0.4 });
    await sleep(500);
  }, { hold: 0.1, speed: 1.1 });

  await d.step("Study the deck: flip and rate", async () => {
    await d.click(page.getByTestId("deck-card").last().getByTestId("deck-study-now"));
    const overlay = page.getByTestId("study-overlay");
    await d.gap(() => overlay.getByTestId("flip-card").waitFor());
    await sleep(600);
    await d.click(overlay.getByTestId("flip-card"));
    await d.gap(() => overlay.getByTestId("ratings").waitFor());
    await sleep(700);
    await d.click(overlay.locator('[data-rating="3"]'));
    await sleep(450);
    await d.click(overlay.getByTestId("flip-card"));
    await d.gap(() => overlay.getByTestId("ratings").waitFor());
    await sleep(500);
    await d.click(overlay.locator('[data-rating="4"]'));
    await sleep(400);
    await d.click(page.getByTestId("study-overlay-close"));
    await d.gap(() => overlay.waitFor({ state: "detached" }));
    await sleep(300);
  }, { hold: 0.1, speed: 1.2 });

  await d.step("A wrong answer, explained with its slide", async () => {
    const card = page.getByTestId("quiz-card").last();
    await card.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    await sleep(700);
    await d.click(card.locator('[data-choice="a"]'));
    await d.gap(() => card.getByTestId("source-quote").waitFor());
    await sleep(300);
    await card.getByTestId("source-quote").evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    await sleep(600);
    await d.to(card.getByTestId("source-quote"), { dx: 0.25, dy: 0.5 });
    await sleep(1700);
  }, { hold: 0.6 });
  await finish(id, ctx, page, d);
}

async function studentStudy(browser) {
  const id = "student-study";
  const setup = await signIn(browser, "student@hermes.test", "student-password", "/app");
  const tok = await token(setup.page);
  // A student's chat (the role's suggestion chips); the seeded account has no learner profile yet.
  await api(tok, "PATCH", "/v1/edu/profile", { role: "student" });
  // The due chip needs cards due: give the student a deck if the seed has none due right now.
  const due = await api(tok, "GET", "/v1/edu/review/due?limit=1");
  if (due.counts.new + due.counts.learning + due.counts.review === 0) {
    await api(tok, "POST", "/v1/edu/decks", { title: "Biology: cells", cards: [
      { front_md: "What does the mitochondrion do?", back_md: "Makes ATP by cellular respiration." },
      { front_md: "What holds a cell's DNA?", back_md: "The nucleus." },
      { front_md: "Where are proteins made?", back_md: "On ribosomes." },
    ] });
  }
  const ctx = await recordingContext(browser, setup, id);
  await setup.ctx.close();
  const page = await ctx.newPage();
  const d = director(page, Date.now());
  const box = page.getByLabel("Message Vixi");
  const send = async (text) => {
    await d.click(box, { dx: 0.3 });
    await d.type(text);
    await sleep(200);
    await page.keyboard.press("Enter");
  };
  await page.goto(`${BASE}/app`);
  await box.waitFor();
  await page.getByTestId("due-chip").waitFor();
  await sleep(1000);

  await d.step("Graphs you can drag", async () => {
    await sleep(400);
    await send("Graph y = a sin(bx)");
    const graph = page.getByTestId("graph").last();
    await d.gap(() => graph.getByTestId("graph-slider-a").waitFor({ timeout: 20_000 }));
    await sleep(400);
    await graph.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    await sleep(600);
    await d.drag(graph.getByTestId("graph-slider-a"), 5 / 6, 1 / 6 + 0.02, 1700);
    await sleep(500);
  }, { hold: 0.2, speed: 1.3 });

  await d.step("Quiz me: answers checked as you go", async () => {
    await send("Quiz me on derivatives");
    const card = page.getByTestId("quiz-card").last();
    await d.gap(() => card.getByTestId("answer-input").waitFor({ timeout: 20_000 }));
    await sleep(300);
    await card.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    await sleep(600);
    await d.click(card.getByTestId("answer-input"));
    await d.type("3x^2", 90);
    await sleep(200);
    await d.click(card.getByTestId("question").getByRole("button", { name: "Check" }));
    await d.gap(() => card.getByTestId("feedback").waitFor());
    await sleep(900);
  }, { hold: 0.2, speed: 1.3 });

  await d.step("Cards due, right above the chat", async () => {
    await d.to(page.getByTestId("due-chip"), { dx: 0.4 });
    await sleep(500);
    await d.click(page.getByTestId("due-chip"));
    await d.gap(() => page.getByTestId("study-overlay").getByTestId("flip-card").waitFor());
    await sleep(500);
  }, { hold: 0.1, speed: 1.3 });

  await d.step("Flip and rate each card", async () => {
    const overlay = page.getByTestId("study-overlay");
    await d.click(overlay.getByTestId("flip-card"));
    await d.gap(() => overlay.getByTestId("ratings").waitFor());
    await sleep(700);
    await d.click(overlay.locator('[data-rating="3"]'));
    await sleep(450);
    await d.click(overlay.getByTestId("flip-card"));
    await d.gap(() => overlay.getByTestId("ratings").waitFor());
    await sleep(600);
    await d.click(overlay.locator('[data-rating="4"]'));
    await sleep(1100);
  }, { hold: 0.5, speed: 1.3 });
  await finish(id, ctx, page, d);
}

async function teacherGrading(browser) {
  const id = "teacher-grading";
  const setup = await signUp(browser, "Dana Brooks", `dana.${Date.now().toString(36)}@example.test`, "correct-horse-42", "teacher");
  const tok = await token(setup.page);
  const scan = await scanPdf(browser, await worksheetJpgs(browser, BATCH.map((name) => ({ name }))));
  const ctx = await recordingContext(browser, setup, id);
  await setup.ctx.close();
  const page = await ctx.newPage();
  const d = director(page, Date.now());
  const box = page.getByLabel("Message Vixi");
  const FIT = { w1: ["Arithmetic error", "Wrong final answer"], w2: ["Wrong slope", "Wrong intercept (sign)"] };
  let pick = null;
  await page.goto(`${BASE}/app`);
  await box.waitFor();
  await page.getByTestId("suggestion").filter({ hasText: "Grade a stack of worksheets" }).waitFor();
  await sleep(900);

  await d.step("Attach one scan of the stack", async () => {
    await sleep(400);
    await attach(page, d, () => d.click(page.getByTestId("suggestion").filter({ hasText: "Grade a stack of worksheets" })),
      [{ name: "Linear equations scan.pdf", mimeType: "application/pdf", buffer: scan }]);
    await sleep(300);
    await d.click(box, { dx: 0.6 });
    await page.keyboard.press("End");
    await d.type("Linear equations worksheet");
    await sleep(300);
  }, { hold: 0.1, speed: 1.2 });

  // Grading runs in the mock; the scan's pages are shown from here on as worksheets whose slips match what Vixi found
  // (the mock grader can't read pages, so it draws its own), so every pin sits on a real slip.
  await d.step("Vixi splits it by name and grades it", async () => {
    await page.keyboard.press("Enter");
    const card = page.getByTestId("batch-card").last();
    await d.gap(() => card.waitFor({ timeout: 30_000 }));
    await d.gap(() => card.getByTestId("batch-row").nth(BATCH.length - 1).waitFor());
    const batchId = await card.getAttribute("data-edu-id");
    const subs = await api(tok, "GET", `/v1/edu/assignments/${batchId}/submissions`);
    const rubric = await api(tok, "GET", `/v1/edu/assignments/${batchId}/rubric`);
    const label = Object.fromEntries(rubric.map((r) => [r.id, r.label]));
    const people = subs.map((s) => ({ name: s.studentName, key: s.pages[0]?.blob, slips: Object.fromEntries(s.grades.map((g) => [g.questionId, g.appliedItems.map((i) => label[i])])) }));
    // A student and a question where Vixi took points off a slip: Q1 (arithmetic / wrong answer) or Q2 (slope, intercept).
    for (const qid of ["w1", "w2"]) for (const p of people) if (!pick && p.slips[qid]?.length && p.slips[qid].every((l) => FIT[qid].includes(l))) pick = { p, qid };
    if (pick) pick.p.both = pick.qid;
    const jpgs = await worksheetJpgs(browser, people);
    const byKey = new Map(people.map((p, i) => [p.key, jpgs[i]]));
    await page.route("**/v1/blobs/**", (route) => {
      const key = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^\/v1\/blobs\//, ""));
      const img = byKey.get(key);
      return img ? route.fulfill({ status: 200, contentType: "image/jpeg", body: img }) : route.continue();
    });
    await sleep(500);
    await card.evaluate((el) => el.scrollIntoView({ behavior: "smooth", block: "center" }));
    await sleep(700);
    await d.to(card.getByTestId("batch-row").nth(1), { dx: 0.55 });
    await sleep(900);
  }, { hold: 0.1, speed: 1.15 });

  if (!pick) { await ctx.close(); console.log(`[${id}] Vixi took no points off a slip this time; again`); return false; }
  const qLabel = pick.qid === "w1" ? "1" : "2";
  const other = FIT[pick.qid].find((l) => !pick.p.slips[pick.qid].includes(l));

  await d.step("Review: pins on the page", async () => {
    const card = page.getByTestId("batch-card").last();
    await d.click(card.getByTestId("batch-review"));
    const overlay = page.getByTestId("study-overlay");
    await d.gap(() => overlay.getByTestId("grade-grid").waitFor());
    await sleep(800);
    await d.click(overlay.getByRole("button", { name: new RegExp(`^${pick.p.name}, question ${qLabel}:`) }));
    await d.gap(() => overlay.getByTestId("grade-panel").waitFor());
    await d.gap(() => overlay.getByTestId("pin").first().waitFor());
    await sleep(700);
    await d.click(overlay.getByTestId("pin").first());
    await sleep(900);
  }, { hold: 0.2, speed: 1.2 });

  await d.step("Adjust the rubric, then approve", async () => {
    const overlay = page.getByTestId("study-overlay");
    const item = overlay.getByTestId("rubric-item").filter({ hasText: other });
    await d.click(item.first());
    await sleep(900);
    await d.click(overlay.getByTestId("approve"));
    await sleep(1000);
  }, { hold: 0.2, speed: 1.2 });

  await d.step("Export the grades", async () => {
    await d.click(page.getByTestId("study-overlay-close"));
    await d.gap(() => page.getByTestId("study-overlay").waitFor({ state: "detached" }));
    const card = page.getByTestId("batch-card").last();
    await sleep(400);
    await d.to(card.getByTestId("batch-row").filter({ hasText: pick.p.name }), { dx: 0.6 });
    await sleep(700);
    const dl = page.waitForEvent("download");
    await d.click(card.getByTestId("batch-export-csv"));
    await d.gap(() => dl);
    await sleep(1400);
  }, { hold: 0.5, speed: 1.2 });
  await finish(id, ctx, page, d);
  return true;
}

// ── editing + encoding ──
const ff = (a) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...a], { stdio: ["ignore", "inherit", "inherit"] });
const dur = (f) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString().trim());
const vttTime = (t) => { const ms = Math.round(Math.max(0, t) * 1000); const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60; return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`; };

const POSTER = { "hub-overview": ["Flashcards and a quiz", 1.6], "student-study": ["Graphs you can drag", 2.6], "teacher-grading": ["Review: pins on the page", 2.0] };
function encode(id) {
  const raw = join(WORK, `${id}.raw.webm`);
  const { segs } = JSON.parse(readFileSync(join(WORK, `${id}.json`), "utf8"));
  const rawDur = dur(raw);
  // 1) cut + join the kept segments with short cross-fades
  const parts = [], lens = [];
  segs.forEach((s, i) => {
    const end = Math.min(s.end, rawDur);
    parts.push(`[0:v]trim=start=${s.start.toFixed(3)}:end=${end.toFixed(3)},setpts=(PTS-STARTPTS)/${s.speed},fps=${FPS},format=yuv420p[s${i}]`);
    lens.push((end - s.start) / s.speed);
  });
  let label = "s0", L = lens[0];
  const starts = [0];
  for (let i = 1; i < segs.length; i++) {
    const off = L - XF;
    parts.push(`[${label}][s${i}]xfade=transition=fade:duration=${XF}:offset=${off.toFixed(3)}[x${i}]`);
    starts.push(off);
    label = `x${i}`; L = L + lens[i] - XF;
  }
  const edit = join(WORK, `${id}.edit.mp4`);
  ff(["-i", raw, "-filter_complex", parts.join(";"), "-map", `[${label}]`, "-an", "-c:v", "libx264", "-crf", "10", "-preset", "veryfast", "-pix_fmt", "yuv420p", edit]);
  // 2) seamless loop: the last 0.5 s cross-fades into the first frames
  const D = dur(edit);
  const loop = join(WORK, `${id}.loop.mp4`);
  ff(["-i", edit, "-filter_complex",
    `[0:v]split[a][b];[a]trim=start=${LOOP_XF},setpts=PTS-STARTPTS[main];[b]trim=end=${LOOP_XF},setpts=PTS-STARTPTS[head];[main][head]xfade=transition=fade:duration=${LOOP_XF}:offset=${(D - 2 * LOOP_XF).toFixed(3)},format=yuv420p[v]`,
    "-map", "[v]", "-an", "-c:v", "libx264", "-crf", "10", "-preset", "veryfast", loop]);
  const total = dur(loop);
  // 3) deliverables under 1.5 MB: step the quality down until both fit
  const webm = join(OUT, `${id}.webm`), mp4 = join(OUT, `${id}.mp4`);
  for (const crf of [32, 35, 38, 41, 44, 47]) {
    ff(["-i", loop, "-an", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(crf), "-row-mt", "1", "-deadline", "good", "-cpu-used", "2", "-pix_fmt", "yuv420p", webm]);
    if (statSync(webm).size <= MAX_BYTES) break;
  }
  for (const crf of [23, 25, 27, 29, 31, 33]) {
    ff(["-i", loop, "-an", "-c:v", "libx264", "-crf", String(crf), "-preset", "slow", "-tune", "stillimage", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4]);
    if (statSync(mp4).size <= MAX_BYTES) break;
  }
  // 4) poster: the frame the run is about (POSTER: a step + seconds into it), from the high-quality loop
  const [cap, into] = POSTER[id];
  const pi = Math.max(0, segs.findIndex((s) => s.caption.startsWith(cap)));
  const at = Math.min(total - 0.2, Math.max(0.5, starts[pi] - LOOP_XF + into));
  const poster = join(OUT, `${id}.jpg`);
  for (const q of [3, 5, 7, 9]) {
    ff(["-ss", at.toFixed(2), "-i", loop, "-frames:v", "1", "-q:v", String(q), poster]);
    if (statSync(poster).size <= POSTER_MAX) break;
  }
  // 5) captions: one cue per step on the final (loop-shifted) timeline
  const firsts = segs.map((s, i) => i).filter((i) => !segs[i].cont);
  const cues = firsts.map((i, k) => {
    const a = k === 0 ? 0 : Math.max(0, starts[i] - LOOP_XF + XF / 2);
    const next = firsts[k + 1];
    const b = next === undefined ? total : Math.max(a + 0.5, starts[next] - LOOP_XF + XF / 2);
    return `${k + 1}\n${vttTime(a)} --> ${vttTime(Math.min(b, total))}\n${segs[i].caption}`;
  });
  writeFileSync(join(OUT, `${id}.vtt`), `WEBVTT\n\n${cues.join("\n\n")}\n`);
  const kb = (f) => `${(statSync(f).size / 1024).toFixed(0)} KB`;
  console.log(`[${id}] ${total.toFixed(1)} s · webm ${kb(webm)} · mp4 ${kb(mp4)} · poster ${kb(poster)} (at ${at.toFixed(1)} s)`);
  return { total, at };
}

const RUNNERS = { "hub-overview": hubOverview, "student-study": studentStudy, "teacher-grading": teacherGrading };
try {
  if (!flag("--encode-only")) {
    if (flag("--serve")) await serve();
    const browser = await chromium.launch();
    try {
      for (const id of RUNS) {
        for (let attempt = 1; attempt <= 6; attempt++) if ((await RUNNERS[id](browser)) !== false) break;
      }
    } finally { await browser.close(); }
    stopServers();
  }
  if (!flag("--record-only")) for (const id of RUNS) encode(id);
} finally { stopServers(); }
