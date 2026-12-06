// Screenshot tour of the education (in-chat study cards + overlays, school console, grading) and teams (/app/work)
// screens against a mock API started with MOCK_EDU_CLASSES=1 and a shell dev server.
// UI_BASE=http://127.0.0.1:5191 UI_API=http://127.0.0.1:4720 UI_OUT=/path node apps/website/ui-check/eduwork.mjs desk|phone light|dark [steps]
// Steps: deck, notes, quiz, test, graph, set, plan, grade, capture, school, work, workdetail, admin, onboarding, workstates
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5191";
const API = process.env.UI_API ?? "http://127.0.0.1:4720";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-eduwork") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const phone = form === "phone";
const vp = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch();
const newCtx = async () => {
  const c = await browser.newContext({ viewport: vp, isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, colorScheme: theme });
  await c.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
  return c;
};
let context = await newCtx();
let page = await context.newPage();
const errors = [];
const watch = (p) => {
  p.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
};
watch(page);
const tag = `${form}-${theme}`;
const shot = async (name, opts = {}) => { await page.waitForTimeout(450); await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");
const newChat = async () => { await page.goto(BASE + "/app"); await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(500); };
const send = async (text) => { await box().fill(text); await page.keyboard.press("Enter"); };
const idle = async (max = 30000) => { const t0 = Date.now(); await page.waitForTimeout(1200); while (Date.now() - t0 < max) { if (!(await page.locator("[data-role=assistant][data-status=streaming]").count())) break; await page.waitForTimeout(400); } await page.waitForTimeout(700); };
const mock = async (path, body) => { const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); if (!r.ok) throw new Error(`${path} ${r.status}`); return r.json(); };
const token = () => page.evaluate(async () => {
  const fromIdb = await new Promise((resolve) => {
    const req = indexedDB.open("hermes", 1);
    req.onsuccess = () => { try { const g = req.result.transaction("kv", "readonly").objectStore("kv").get("hermes.tokens"); g.onsuccess = () => resolve(g.result); g.onerror = () => resolve(undefined); } catch { resolve(undefined); } };
    req.onerror = () => resolve(undefined);
  });
  const raw = fromIdb ?? localStorage.getItem("hermes.tokens");
  return raw ? JSON.parse(raw).accessToken : "";
});
const api = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: { authorization: `Bearer ${await token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return r.json().catch(() => null);
};
const signUp = async (name = "Test User") => {
  const email = `ew${Date.now()}${Math.floor(Math.random() * 1000)}@example.com`;
  await page.goto(BASE + "/signup");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-42");
  await page.getByRole("button", { name: /^Create my/ }).click();
  await page.waitForTimeout(5000);
  for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const sk = page.getByRole("button", { name: "Skip", exact: true }); const b = (await sk.count()) ? sk.first() : page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
  try { await box().waitFor({ timeout: 30000 }); } catch (e) { await shot("FAIL-signup"); console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 10), null, 1)); throw e; }
  return email;
};
const signIn = async (email, password, next) => {
  await page.goto(`${BASE}/signin?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForTimeout(3500);
};
const overlay = () => page.getByTestId("study-overlay");
const card = (id) => page.getByTestId(id).last();
const cardShot = async (id, name) => { const c = card(id); await c.waitFor({ timeout: 20000 }); await c.scrollIntoViewIfNeeded(); await shot(name); };

const EDU = ["grade", "print", "lms"];
const WORK = [];
let email = null;
if (EDU.some(want) || WORK.some(want)) {
  email = await signUp();
  if (EDU.some(want)) await mock("/__mock/edu/seed", { email, role: "student" });
}


const scrollOverlay = async (sel) => { const el = overlay().locator(sel).first(); if (await el.count()) { await el.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(300); } };
await step("grade", async () => {
  await newChat(); await send("grade these worksheets"); await idle(40000);
  const kind = (await page.getByTestId("batch-card").count()) ? "batch" : "assignment";
  await card(`${kind}-card`).getByTestId(kind === "batch" ? "batch-review" : "assignment-open").click();
  await overlay().waitFor(); await page.waitForTimeout(1800); await shot("g10-grid");
  await scrollOverlay('[data-testid="grade-grid"]'); await shot("g11-grid-table");
  const cell = overlay().getByTestId("grid-cell").first();
  if (await cell.count()) { await cell.click(); await page.waitForTimeout(1800); await shot("g20-question"); } else console.log("no grid cell");
  await scrollOverlay('[data-testid="grade-panel"]'); await shot("g21-panel");
  const item = overlay().getByTestId("rubric-item");
  console.log("rubric items", await item.count());
  if (await item.count()) {
    const off = overlay().locator('[data-testid="rubric-item"][data-on="false"]').first();
    if (await off.count()) { await off.click(); await page.waitForTimeout(900); }
    await scrollOverlay('[data-testid="rubric-items"]'); await shot("g22-rubric-toggled");
    const pin = overlay().locator('[data-testid="rubric-items"] button[aria-label*="in on"], [data-testid="rubric-items"] button[title*="in"]').first();
    if (await pin.count()) { await pin.click(); await page.waitForTimeout(500); await overlay().evaluate((el) => el.querySelector(".overflow-y-auto")?.scrollTo(0, 0)); await page.waitForTimeout(300); await shot("g23-placing");
      const pv = overlay().getByTestId("page-view").first(); if (await pv.count()) { await pv.click({ position: { x: 120, y: 160 } }).catch(() => {}); await page.waitForTimeout(900); await shot("g24-pin-placed"); } }
    const edit = overlay().locator('[data-testid="rubric-items"] button[title*="veryone"], [data-testid="rubric-items"] button[aria-label^="Edit"]').first();
    if (await edit.count()) { await edit.click(); await page.waitForTimeout(500); await scrollOverlay('[data-testid="item-editor"]'); await shot("g25-item-editor"); await overlay().getByRole("button", { name: "Cancel" }).first().click().catch(() => {}); }
  }
  const add = overlay().getByTestId("grade-panel").getByRole("button", { name: "Add" }).first();
  if (await add.count()) { await add.click(); await page.waitForTimeout(400); }
  const fb = overlay().getByTestId("grade-panel").getByRole("radio", { name: "Edit" }).first();
  if (await fb.count()) { await fb.click(); await page.waitForTimeout(400); }
  await overlay().evaluate((el) => { const s = el.querySelector(".overflow-y-auto"); s?.scrollTo(0, s.scrollHeight); }); await page.waitForTimeout(400); await shot("g26-adjust-feedback");
  await overlay().evaluate((el) => el.querySelector(".overflow-y-auto")?.scrollTo(0, 0));
  const ap = overlay().getByTestId("approve"); if (await ap.count()) { await ap.click(); await page.waitForTimeout(1200); await shot("g27-approved-next"); }
  if (!phone) { await page.keyboard.press("?"); await page.waitForTimeout(600); await shot("g28-shortcuts"); await page.keyboard.press("Escape"); await page.waitForTimeout(400); }
  const gridOpt = overlay().getByRole("radio", { name: /grid/i }).first();
  if (await gridOpt.count()) { await gridOpt.click(); await page.waitForTimeout(700); await shot("g29-grid-after"); }
  const rel = overlay().getByTestId("release"); if (await rel.count() && await rel.isEnabled()) { await rel.click(); await page.waitForTimeout(700); await shot("g30-release"); await page.keyboard.press("Escape"); }
});
await step("lms", async () => {
  await newChat();
  await page.locator('button[aria-label="Attach"]').first().click(); await page.waitForTimeout(400);
  const it = page.getByRole("menuitem", { name: /classroom|canvas/i }).first();
  if (!(await it.count())) { console.log("no lms menu item"); await shot("l10-attach-menu"); return; }
  await it.click(); await page.getByTestId("lms-picker").waitFor({ timeout: 8000 }); await page.waitForTimeout(1200); await shot("l11-lms-picker");
  const c = page.getByTestId("lms-course").first(); if (await c.count()) { await c.click(); await page.waitForTimeout(1200); }
  const w = page.getByTestId("lms-work").first(); if (await w.count()) { await w.click(); await page.waitForTimeout(500); }
  await shot("l12-lms-picked");
});
await step("print", async () => {
  await newChat(); await send("quiz me on derivatives"); await idle();
  await card("quiz-card").getByTestId("quiz-full-screen").click(); await overlay().waitFor(); await page.waitForTimeout(800);
  const m = page.url().match(/study=quiz(?::|%3A)([0-9a-f-]{36})/);
  if (!m) { console.log("no quiz id", page.url()); return; }
  const q = { id: m[1] };
  await page.goto(`${BASE}/app/learn/print/quiz/${q.id}?key=1`); await page.getByTestId("print-question").first().waitFor({ timeout: 15000 }); await page.waitForTimeout(800); await shot("p10-print-key"); await shot("p11-print-key-full", { fullPage: true });
  await page.goto(`${BASE}/app/learn/print/quiz/${q.id}`); await page.getByTestId("print-question").first().waitFor({ timeout: 15000 }); await page.waitForTimeout(800); await shot("p12-print");
});
await step("school", async () => {
  await context.close(); context = await newCtx(); page = await context.newPage(); watch(page);
  await signIn("admin@hermes.test", "admin-password", "/app/settings/school");
  await page.waitForTimeout(2500); await shot("s10-overview");
  const scroller = () => page.getByTestId("school-console");
  const down = async (name) => { for (let i = 1; i <= 3; i++) { const more = await scroller().evaluate((el) => { const before = el.scrollTop; el.scrollBy(0, el.clientHeight - 120); return el.scrollTop > before + 4; }); if (!more) break; await shot(`${name}-${i + 1}`); } await scroller().evaluate((el) => el.scrollTo(0, 0)); };
  await down("s10-overview");
  if (!phone) { const bar = page.locator('[data-testid="daily-chart"] [tabindex="0"]').nth(2); if (await bar.count()) { await bar.hover(); await page.waitForTimeout(400); await shot("s10-overview-hover"); } }
  for (const tab of ["classes", "teachers", "students", "policies", "lms", "data"]) {
    const t = page.locator(`[data-tab="${tab}"]`).first();
    if (!(await t.count())) { console.log("no tab", tab); continue; }
    await t.click(); await page.waitForTimeout(1300); await shot(`s20-${tab}`); await down(`s20-${tab}`);
    if (tab === "policies") {
      await page.getByTestId("lock-tutorMode").click(); await page.getByRole("radio", { name: "Socratic" }).click().catch(() => {}); await page.waitForTimeout(600); await shot("s21-policies-unsaved");
      await page.getByRole("button", { name: /discard/i }).click().catch(() => {}); await page.waitForTimeout(300);
    }
  }
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
