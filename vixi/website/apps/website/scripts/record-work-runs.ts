// Records the short "Vixi AI for Work" product clips for the marketing /teams page (ledger E4.2), against the mock
// API's Acme Robotics scenario. Frames come from the CDP screencast (lossless-ish JPEG at 2× DPR) with their real
// timestamps, so the encode is sharp and paced exactly like the browser; Playwright's built-in recordVideo is a
// 1 Mbit/s VP8 stream, too soft for text at this size.
//
// 1. Build + serve the app against the mock on spare ports:
//      NEXT_DIST_DIR=.next-rec pnpm build && git checkout tsconfig.json
//      MOCK_API_PORT=4560 MOCK_EDGE_PORT=4561 pnpm --filter @hermes/mock-api start &
//      NEXT_DIST_DIR=.next-rec PORT=3560 HERMES_API_URL=http://127.0.0.1:4560 HERMES_EDGE_URL=http://127.0.0.1:4561 node scripts/serve-standalone.mjs &
// 2. Record (one or more clip ids; default all) into REC_OUT (default ./.rec):
//      pnpm --filter @hermes/mock-api exec tsx ../../apps/website/scripts/record-work-runs.ts [ask teammate workflow ivy exposure] [--dark] [--explore]
//    Each clip writes OUT/<id>[-dark]/frames/*.jpg + frames.txt (an ffmpeg concat list with real durations).
// 3. Encode: resample frames.txt to a constant 30 fps image sequence (hold each frame for its real duration; the
//    concat demuxer rounds the many sub-frame durations up and drifts), then 1280 px wide, no audio:
//      ffmpeg -framerate 30 -i seq/%05d.jpg -vf scale=1280:-2:flags=lanczos,format=yuv420p -c:v libx264 -crf 21 -movflags +faststart -an <id>.mp4
//      ffmpeg -framerate 30 -i seq/%05d.jpg -vf scale=1280:-2:flags=lanczos,format=yuv420p -c:v libvpx-vp9 -b:v 0 -crf 34 -row-mt 1 -an <id>.webm
//    Poster = last frame (finished state) as WebP. Output lives in the marketing site: public/brand/video/work/.
import { chromium, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from "@playwright/test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const BASE = process.env.REC_BASE_URL ?? "http://127.0.0.1:3560";
const API = process.env.REC_API_URL ?? "http://127.0.0.1:4560";
const OUT = resolve(process.env.REC_OUT ?? join(process.cwd(), ".rec"));
const VIEW = { width: 1440, height: 900 };
const args = process.argv.slice(2);
const DARK = args.includes("--dark");
const EXPLORE = args.includes("--explore");
const ids = args.filter((a) => !a.startsWith("--"));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);

// ---------- visible cursor + brand guard (injected before any page script) ----------
const INIT = `(() => {
  // tsx keeps function names via a __name helper that page.evaluate bodies then reference.
  window.__name = (f) => f;
  const ARROW = '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"><path d="M5 3.2v16.1l4.3-4.1 2.7 6.1 2.6-1.1-2.7-6h5.9z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  function mount() {
    if (document.getElementById('__rec_cursor')) return;
    const c = document.createElement('div');
    c.id = '__rec_cursor';
    c.innerHTML = ARROW + '<span></span>';
    c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:22px;height:22px;transform:translate(-100px,-100px);will-change:transform;filter:drop-shadow(0 1px 2px rgba(0,0,0,.25))';
    const ring = c.querySelector('span');
    ring.style.cssText = 'position:absolute;left:-11px;top:-11px;width:26px;height:26px;border-radius:50%;background:rgba(80,80,90,.18);transform:scale(0);transition:transform .18s ease, opacity .3s ease;opacity:0';
    document.body.appendChild(c);
    const st = document.createElement('style');
    st.textContent = 'nextjs-portal,[data-nextjs-toast],[data-next-badge-root],#__next-build-watcher{display:none!important} *{caret-color:auto} ::-webkit-scrollbar{width:0!important;height:0!important} html,*{scrollbar-width:none!important}';
    document.head.appendChild(st);
    // Hydration can drop foreign nodes: keep both attached.
    setInterval(() => { if (!c.isConnected) document.body.appendChild(c); if (!st.isConnected) document.head.appendChild(st); }, 100);
    const pos = window.__recPos || [-100, -100];
    c.style.transform = 'translate(' + pos[0] + 'px,' + pos[1] + 'px)';
    addEventListener('mousemove', (e) => { if (!c.isConnected) document.body.appendChild(c); window.__recPos = [e.clientX, e.clientY]; c.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)'; }, true);
    addEventListener('mousedown', () => { ring.style.transform = 'scale(1)'; ring.style.opacity = '1'; }, true);
    addEventListener('mouseup', () => { ring.style.transform = 'scale(1.5)'; ring.style.opacity = '0'; setTimeout(() => { ring.style.transform = 'scale(0)'; }, 300); }, true);
  }
  // Brand guard: the product is Vixi AI; no stray legacy name may reach a frame.
  function scrub(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) if (/Hermes/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(/Hermes/g, 'Vixi AI');
  }
  function start() {
    mount();
    // After hydration only (scrubbing server HTML first would trip React's text check).
    addEventListener('load', () => setTimeout(guard, 800));
  }
  function guard() {
    scrub(document.body);
    new MutationObserver((ms) => { for (const m of ms) { for (const a of m.addedNodes) { if (a.nodeType === 3) { if (/Hermes/.test(a.nodeValue)) a.nodeValue = a.nodeValue.replace(/Hermes/g, 'Vixi AI'); } else if (a.nodeType === 1) scrub(a); } if (m.type === 'characterData' && /Hermes/.test(m.target.nodeValue)) m.target.nodeValue = m.target.nodeValue.replace(/Hermes/g, 'Vixi AI'); } })
      .observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }
  if (document.body) start(); else addEventListener('DOMContentLoaded', start);
})();`;

// ---------- human-paced input ----------
let cursor = { x: VIEW.width * 0.62, y: VIEW.height * 0.72 };
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

async function moveTo(page: Page, x: number, y: number, ms?: number) {
  const from = { ...cursor };
  const dist = Math.hypot(x - from.x, y - from.y);
  const dur = ms ?? Math.min(1100, 380 + dist * 0.55);
  const steps = Math.max(8, Math.round(dur / 16));
  // A gentle arc, like a wrist.
  const bend = Math.min(60, dist * 0.08) * (Math.random() < 0.5 ? -1 : 1);
  const nx = -(y - from.y) / (dist || 1), ny = (x - from.x) / (dist || 1);
  for (let i = 1; i <= steps; i++) {
    const t = ease(i / steps);
    const arc = Math.sin(Math.PI * t) * bend;
    await page.mouse.move(from.x + (x - from.x) * t + nx * arc, from.y + (y - from.y) * t + ny * arc);
    await sleep(dur / steps);
  }
  cursor = { x, y };
}
async function centerOf(l: Locator, dx = 0.5, dy = 0.5) {
  await l.waitFor({ state: "visible" });
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width * dx, y: b.y + b.height * dy };
}
async function hover(page: Page, l: Locator, ms?: number, dx = 0.5, dy = 0.5) {
  const p = await centerOf(l, dx, dy);
  await moveTo(page, p.x, p.y, ms);
}
async function click(page: Page, l: Locator, opts: { pause?: number; dx?: number; dy?: number } = {}) {
  await hover(page, l, undefined, opts.dx, opts.dy);
  await sleep(opts.pause ?? rand(140, 220));
  await page.mouse.down();
  await sleep(rand(70, 110));
  await page.mouse.up();
}
/** Eases the nearest scroll container so that `l` sits `top` px below the viewport top. */
async function scrollTo(page: Page, l: Locator, top = 120, ms = 900) {
  await l.waitFor({ state: "attached" });
  await l.evaluate(async (el, { top, ms }) => {
    let sc: HTMLElement | null = el.parentElement;
    while (sc && !(sc.scrollHeight > sc.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    const box = (sc || document.scrollingElement) as HTMLElement;
    const from = box.scrollTop;
    const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, from + el.getBoundingClientRect().top - top));
    const t0 = performance.now();
    await new Promise<void>((done) => {
      function step(now: number) {
        const k = Math.min(1, (now - t0) / ms);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        box.scrollTop = from + (to - from) * e;
        if (k < 1) requestAnimationFrame(step); else done();
      }
      requestAnimationFrame(step);
    });
  }, { top, ms });
}
async function type(page: Page, text: string) {
  for (const ch of text) {
    await page.keyboard.type(ch);
    let d = rand(38, 78);
    if (ch === " ") d += rand(10, 40);
    if (/[,.?]/.test(ch)) d += rand(80, 160);
    await sleep(d);
  }
}

// ---------- screencast capture ----------
interface Rec { cdp: CDPSession; frames: Array<{ file: string; ts: number }>; dir: string; mark: number | null; stopped: boolean; n: number }
async function startRec(page: Page, dir: string): Promise<Rec> {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "frames"), { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const rec: Rec = { cdp, frames: [], dir, mark: null, stopped: false, n: 0 };
  const { writeFile } = await import("node:fs/promises");
  cdp.on("Page.screencastFrame", async (f) => {
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    if (rec.stopped || rec.mark === null) return;
    const file = `f${String(rec.n++).padStart(5, "0")}.jpg`;
    rec.frames.push({ file, ts: f.metadata.timestamp ?? Date.now() / 1000 });
    await writeFile(join(dir, "frames", file), Buffer.from(f.data, "base64"));
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: VIEW.width * 2, maxHeight: VIEW.height * 2, everyNthFrame: 1 });
  return rec;
}
/** Starts keeping frames from now (the dead time before it is dropped). */
function action(rec: Rec) { rec.mark = Date.now() / 1000; }
async function stopRec(rec: Rec, holdSec = 1.4) {
  await sleep(holdSec * 1000);
  const end = Date.now() / 1000;
  rec.stopped = true;
  await rec.cdp.send("Page.stopScreencast").catch(() => {});
  await sleep(300);
  const lines = ["ffconcat version 1.0"];
  rec.frames.forEach((f, i) => {
    const next = rec.frames[i + 1]?.ts ?? end;
    lines.push(`file 'frames/${f.file}'`, `duration ${Math.max(0.001, next - f.ts).toFixed(4)}`);
  });
  lines.push(`file 'frames/${rec.frames.at(-1)!.file}'`);
  writeFileSync(join(rec.dir, "frames.txt"), lines.join("\n") + "\n");
  const dur = end - rec.frames[0]!.ts;
  console.log(`  ${rec.frames.length} frames, ${dur.toFixed(1)} s → ${rec.dir}`);
}

// ---------- account + seed ----------
async function seedState(browser: Browser) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport: VIEW });
  const page = await ctx.newPage();
  const email = `rec-${Date.now().toString(36)}@acme-robotics.example`;
  await page.goto("/signup");
  await page.getByLabel("Name").fill("Dana Reyes");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-42");
  await page.getByRole("button", { name: /^Create my/ }).click();
  await page.locator("textarea").first().waitFor({ timeout: 60_000 });
  // The theme preference as Settings saves it; every clip's page must pick it up on load (checked after settle).
  await page.evaluate((t) => localStorage.setItem("hermes:theme", t), DARK ? "dark" : "light");
  const state = await ctx.storageState({ indexedDB: true });
  await ctx.close();
  return { email, state };
}
async function seed(email: string) {
  const r = await fetch(`${API}/__mock/work/seed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, role: "owner" }) });
  if (!r.ok) throw new Error(`seed ${r.status}`);
}
async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.locator(".wk-skel").first().waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  await page.locator('[data-testid="org-name"]').filter({ visible: true }).first().waitFor({ timeout: 15_000 });
  await sleep(700);
}

// ---------- clips ----------
type Clip = (page: Page, rec: Rec) => Promise<void>;
const CLIPS: Record<string, { path: string; run: Clip }> = {
  ask: {
    path: "/app/work/ask",
    async run(page, rec) {
      const box = page.getByLabel("Ask a question");
      action(rec);
      await sleep(500);
      await click(page, box, { dx: 0.3 });
      await sleep(250);
      await type(page, "What's our travel per diem?");
      await sleep(300);
      await page.keyboard.press("Enter");
      const first = page.getByTestId("answer").first();
      await first.waitFor();
      await sleep(1000);
      await hover(page, first.getByTestId("source").nth(1), 750, 0.35);
      await sleep(900);
      await hover(page, first.getByTestId("source").nth(0), 600, 0.35);
      await sleep(900);
      await click(page, box, { dx: 0.3 });
      await sleep(200);
      await type(page, "What's the FY27 budget for engineering?");
      await sleep(250);
      await page.keyboard.press("Enter");
      const hint = page.getByTestId("restricted-hint");
      await hint.waitFor();
      await sleep(1100);
      await click(page, hint.getByRole("button", { name: "Request access" }));
      await sleep(600);
      const why = hint.getByLabel(/Why do you need it/);
      await why.waitFor();
      await type(page, "Planning Q1 hiring");
      await sleep(300);
      await click(page, hint.getByRole("button", { name: "Send request" }));
      await page.getByTestId("access-sent").waitFor();
    },
  },
  teammate: {
    path: "/app/work/teammates",
    async run(page, rec) {
      action(rec);
      await sleep(600);
      await click(page, page.getByTestId("teammate-card").filter({ hasText: "Penny" }));
      await page.getByTestId("stage-stepper").waitFor();
      await settle(page);
      // Opens on what Penny does, in plain words.
      await hover(page, page.getByTestId("teammate-summary"), 800, 1.03, 0.5);
      await sleep(1400);
      await scrollTo(page, page.getByTestId("stage-stepper"), 150, 1000);
      await sleep(500);
      await click(page, page.getByRole("radio", { name: "Tasks" }));
      await sleep(1100);
      await click(page, page.getByRole("radio", { name: "Scorecard" }));
      await page.getByTestId("scorecard").waitFor();
      await sleep(800);
      await hover(page, page.getByTestId("scorecard"), 700, 0.45, 0.35);
      await sleep(500);
      await click(page, page.locator("aside.wk-side").getByRole("link", { name: /^Approvals/ }));
      await page.getByTestId("approval").first().waitFor();
      await settle(page);
      await sleep(500);
      const item = page.getByTestId("approval").filter({ has: page.getByTestId("taint-banner") });
      await hover(page, item.getByTestId("taint-banner"), 700, 0.35);
      await sleep(700);
      await scrollTo(page, item.getByLabel("Note (optional)"), 520, 700);
      await click(page, item.getByLabel("Note (optional)"), { dx: 0.25 });
      await type(page, "Checked the answers");
      await sleep(300);
      await click(page, item.getByRole("button", { name: "Approve", exact: true }));
      await item.getByTestId("approval-result").waitFor();
    },
  },
  workflow: {
    path: "/app/work/workflows/new",
    async run(page, rec) {
      const box = page.getByLabel("Describe it in a sentence");
      action(rec);
      await sleep(500);
      await click(page, box, { dx: 0.3, dy: 0.4 });
      await type(page, "Every Friday at 3pm, summarize Linear issues, Mia approves, post to #eng-weekly");
      await sleep(400);
      await click(page, page.getByRole("button", { name: "Build the workflow" }));
      await page.getByTestId("compiled").waitFor();
      await sleep(400);
      await scrollTo(page, page.getByTestId("compiled"), 60, 1000);
      await sleep(800);
      await scrollTo(page, page.getByTestId("save-workflow"), 600, 700);
      await click(page, page.getByTestId("save-workflow"));
      await page.getByTestId("estimate").waitFor();
      await settle(page);
      await sleep(400);
      await scrollTo(page, page.getByTestId("dry-run"), 450, 800);
      await click(page, page.getByTestId("dry-run"));
      await page.getByTestId("run-result").waitFor();
      await sleep(700);
      await scrollTo(page, page.getByTestId("run-result"), 200, 900);
      await sleep(600);
      await hover(page, page.getByTestId("estimate"), 800, 0.3);
    },
  },
  ivy: {
    path: "/app/work/teammates",
    async run(page, rec) {
      action(rec);
      await sleep(800);
      await click(page, page.getByTestId("teammate-card").filter({ hasText: "Ivy" }));
      await page.getByTestId("stage-stepper").waitFor();
      await settle(page);
      await sleep(500);
      await scrollTo(page, page.getByTestId("stage-stepper"), 150, 1000);
      await sleep(400);
      await click(page, page.getByRole("radio", { name: "Tasks" }));
      await sleep(400);
      await hover(page, page.getByTestId("task-row").first(), 700, 0.3);
      await sleep(1200);
      await click(page, page.locator("aside.wk-side").getByRole("link", { name: /^Audit log/ }));
      await page.getByTestId("audit-row").first().waitFor();
      await settle(page);
      await sleep(600);
      await click(page, page.getByTestId("audit-row").filter({ hasText: "browser.fill" }), { dx: 0.3 });
      const drawer = page.getByTestId("audit-drawer");
      await drawer.getByRole("img", { name: "Screenshot of the step" }).waitFor();
      await sleep(1200);
      await hover(page, drawer.getByRole("img", { name: "Screenshot of the step" }), 800, 0.5, 0.4);
      await sleep(800);
    },
  },
  exposure: {
    path: "/app/work/admin/exposure",
    async run(page, rec) {
      action(rec);
      await sleep(900);
      await hover(page, page.getByTestId("exposure-top").getByRole("listitem").first(), 800, 0.3);
      await sleep(900);
      const critical = page.getByTestId("finding").filter({ hasText: "Customer contracts" });
      await scrollTo(page, critical, 260, 1100);
      await sleep(600);
      await click(page, critical.getByRole("button", { name: "Fix: Limit to Acme Robotics" }));
      await critical.getByTestId("finding-fixed").waitFor();
      await sleep(1300);
      await scrollTo(page, page.getByTestId("exposure-summary"), 140, 1000);
      await sleep(400);
      await hover(page, page.getByTestId("exposure-headline"), 700, 0.4);
    },
  },
};

async function explore(page: Page, dir: string) {
  for (const [who, tabs] of [["Ivy", ["Proposals", "Tasks"]], ["Penny", ["Tasks", "Scorecard"]]] as const) {
    await page.goto("/app/work/teammates"); await settle(page);
    await page.getByTestId("teammate-card").filter({ hasText: who }).click();
    await page.getByTestId("stage-stepper").waitFor(); await settle(page);
    for (const tab of tabs) {
      await page.getByRole("radio", { name: tab }).click(); await sleep(500);
      await page.screenshot({ path: join(dir, `tm-${who}-${tab}.png`), fullPage: true });
    }
  }
  await page.goto("/app/work/admin/exposure"); await settle(page);
  await page.screenshot({ path: join(dir, `exposure-full.png`), fullPage: true });
}

const browser = await chromium.launch({ headless: true });
try {
  const { email, state } = await seedState(browser);
  console.log("account", email);
  const run = ids.length ? ids : Object.keys(CLIPS);
  if (EXPLORE) {
    await seed(email);
    const ctx = await browser.newContext({ baseURL: BASE, viewport: VIEW, storageState: state });
    await ctx.addInitScript(INIT);
    const dir = join(OUT, "explore"); mkdirSync(dir, { recursive: true });
    await explore(await ctx.newPage(), dir);
    await ctx.close();
  } else for (const id of run) {
    const clip = CLIPS[id];
    if (!clip) throw new Error(`unknown clip ${id}`);
    console.log("clip", id);
    await seed(email);
    const ctx: BrowserContext = await browser.newContext({ baseURL: BASE, viewport: VIEW, deviceScaleFactor: 2, storageState: state, colorScheme: DARK ? "dark" : "light", reducedMotion: "no-preference" });
    await ctx.addInitScript(INIT);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('  pageerror', e.message));
    cursor = { x: VIEW.width * 0.62, y: VIEW.height * 0.72 };
    await page.goto(clip.path);
    await settle(page);
    const theme = await page.evaluate(() => document.documentElement.dataset.theme);
    if (theme !== (DARK ? "dark" : "light")) throw new Error(`the app ignored the saved theme (got ${theme})`);
    await page.mouse.move(cursor.x, cursor.y);
    const rec = await startRec(page, join(OUT, DARK ? `${id}-dark` : id));
    await sleep(400);
    try { await clip.run(page, rec); } catch (e) { await page.screenshot({ path: join(OUT, `${id}-fail.png`) }); throw e; }
    await stopRec(rec);
    const text = await page.locator("body").innerText();
    if (/hermes/i.test(text)) console.warn("  WARNING: 'Hermes' in page text");
    await ctx.close();
  }
} finally {
  await browser.close();
}
