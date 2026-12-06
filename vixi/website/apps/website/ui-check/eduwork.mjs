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

const EDU = ["deck", "notes", "quiz", "test", "graph", "set", "plan", "grade", "capture"];
const WORK = ["work", "workdetail", "admin", "workstates"];
let email = null;
if (EDU.some(want) || WORK.some(want)) {
  email = await signUp();
  if (EDU.some(want)) await mock("/__mock/edu/seed", { email, role: "student" });
}

await step("deck", async () => {
  await newChat(); await send("make me flashcards on photosynthesis"); await idle();
  await cardShot("deck-card", "e10-deck-card");
  await card("deck-card").getByTestId("flip-card").first().click(); await shot("e11-deck-card-flipped");
  await card("deck-card").getByTestId("deck-study-now").click();
  await overlay().waitFor(); await page.waitForTimeout(800); await shot("e12-review-front");
  await page.getByTestId("show-answer").click(); await page.waitForTimeout(150); await shot("e13-review-midflip");
  await page.waitForTimeout(500); await shot("e14-review-back");
  for (let i = 0; i < 40; i++) {
    if (await page.getByTestId("review-done").count()) break;
    const sa = page.getByTestId("show-answer");
    if (await sa.count()) await sa.click();
    await page.waitForTimeout(380);
    const good = page.locator('[data-testid=ratings] [data-rating="3"]');
    if (await good.count()) await good.click();
    await page.waitForTimeout(380);
    if (i === 2) await shot("e15-review-progress");
  }
  await shot("e16-review-done");
  await page.goto(BASE + "/app?study=review"); await overlay().waitFor(); await page.waitForTimeout(900); await shot("e17-review-due");
  const decks = await api("GET", "/v1/edu/decks");
  const d = Array.isArray(decks) ? decks[0] : decks?.decks?.[0];
  if (d) { await page.goto(`${BASE}/app?study=deck:${d.id}:cards`); await overlay().waitFor(); await page.waitForTimeout(900); await shot("e18-deck-page"); }
});
await step("notes", async () => {
  await newChat(); await send("make me study notes on photosynthesis"); await idle();
  await cardShot("notes-card", "e20-notes-card");
  await card("notes-card").getByTestId("notes-open").click();
  await overlay().waitFor(); await page.waitForTimeout(900); await shot("e21-notes-reader");
});
await step("quiz", async () => {
  await newChat(); await send("quiz me on derivatives"); await idle();
  await cardShot("quiz-card", "e30-quiz-card");
  const qc = card("quiz-card");
  const opt = qc.locator('[role=radio], [data-testid^="choice"]').first();
  if (await opt.count()) { await opt.click(); await page.waitForTimeout(300); const chk = qc.getByRole("button", { name: /check/i }); if (await chk.count()) await chk.click(); await page.waitForTimeout(600); await shot("e31-quiz-card-answered"); }
  await qc.getByTestId("quiz-full-screen").click();
  await overlay().waitFor(); await page.waitForTimeout(900); await shot("e32-quiz-player-start");
  for (let i = 0; i < 12; i++) {
    if (await page.getByTestId("quiz-results").count()) break;
    const start = overlay().getByRole("button", { name: /^start/i }).first();
    if (await start.count()) { await start.click(); await page.waitForTimeout(500); }
    const o = overlay().locator("[role=radio]:not([disabled])").first();
    if (await o.count()) await o.click();
    const inp = overlay().locator("input[type=text]:not([disabled]), textarea:not([disabled])").first();
    if (await inp.count()) await inp.fill("2x");
    await page.waitForTimeout(250);
    if (i === 0) await shot("e33-quiz-player-picked");
    const chk = overlay().getByRole("button", { name: /^check/i }).first();
    if (await chk.count() && await chk.isEnabled()) { await chk.click(); await page.waitForTimeout(600); }
    if (i === 0) await shot("e34-quiz-player-checked");
    const nx = overlay().getByRole("button", { name: /^(next|finish|see (results|score)|skip|submit)/i }).first();
    if (await nx.count() && await nx.isEnabled()) { await nx.click(); await page.waitForTimeout(500); }
  }
  await page.waitForTimeout(900); await shot("e35-quiz-results");
  await shot("e36-quiz-results-full", { fullPage: true });
});
await step("test", async () => {
  await newChat(); await send("make me a practice test"); await idle();
  await cardShot("test-card", "e40-test-card");
  await card("test-card").getByTestId("test-start").click();
  await overlay().waitFor(); await page.waitForTimeout(900); await shot("e41-test-intro");
  const start = overlay().getByRole("button", { name: /^start/i }).first();
  if (await start.count()) { await start.click(); await page.waitForTimeout(700); await shot("e42-test-running"); }
});
await step("graph", async () => {
  await newChat(); await send("graph y = a sin(bx) please"); await idle();
  await cardShot("graph", "e50-graph");
  await card("graph").getByRole("button", { name: "Full screen" }).click(); await page.waitForTimeout(700); await shot("e51-graph-full");
  await page.keyboard.press("Escape");
});
await step("set", async () => {
  const sets = await api("GET", "/v1/edu/sets");
  const s = (Array.isArray(sets) ? sets : sets?.sets ?? [])[0];
  if (!s) { console.log("no set"); return; }
  for (const tab of ["", ":notes", ":cards", ":quizzes", ":sources"]) {
    await page.goto(`${BASE}/app?study=set:${s.id}${tab}`); await overlay().waitFor(); await page.waitForTimeout(1000); await shot(`e60-set${tab.replace(":", "-")}`);
  }
});
await step("plan", async () => {
  const sets = await api("GET", "/v1/edu/sets");
  const s = (Array.isArray(sets) ? sets : sets?.sets ?? [])[0];
  const plans = await api("GET", "/v1/edu/plans");
  let p = (Array.isArray(plans) ? plans : plans?.plans ?? [])[0];
  if (!p && s) { const d = await api("GET", `/v1/edu/sets/${s.id}`); p = d?.plans?.[0] ?? d?.plan ?? null; }
  if (!p) { console.log("no plan"); return; }
  await page.goto(`${BASE}/app?study=plan:${p.id}`); await overlay().waitFor(); await page.waitForTimeout(1000); await shot("e70-plan");
  await page.goto(`${BASE}/app?study=plan:${p.id}:calendar`); await overlay().waitFor(); await page.waitForTimeout(1000); await shot("e71-plan-calendar");
});
await step("capture", async () => {
  await newChat();
  await page.locator('button[aria-label="Attach"]').first().click(); await page.waitForTimeout(400); await shot("e80-attach-menu");
  const cam = page.getByRole("menuitem", { name: /phone camera/i }).first();
  if (await cam.count()) { await cam.click(); await page.waitForTimeout(1200); await shot("e81-capture-sheet"); } else console.log("no phone camera item");
});
await step("grade", async () => {
  await newChat(); await send("grade these worksheets"); await idle(40000);
  const kind = (await page.getByTestId("batch-card").count()) ? "batch" : "assignment";
  await cardShot(`${kind}-card`, "e90-batch-card");
  await card(`${kind}-card`).getByTestId(kind === "batch" ? "batch-review" : "assignment-open").click();
  await overlay().waitFor(); await page.waitForTimeout(1500); await shot("e91-grading");
  const row = overlay().locator('[data-testid="submission-row"], [data-testid="batch-sub"], table tbody tr').first();
  if (await row.count()) { await row.click().catch(() => {}); await page.waitForTimeout(1200); await shot("e92-grading-submission"); }
});

await step("work", async () => {
  await mock("/__mock/work/seed", { email, role: "owner" });
  for (const [n, p] of [["home", ""], ["ask", "/ask"], ["spaces", "/spaces"], ["teammates", "/teammates"], ["workflows", "/workflows"], ["approvals", "/approvals"], ["teammate-new", "/teammates/new"], ["workflow-new", "/workflows/new"]]) {
    await page.goto(BASE + "/app/work" + p); await page.waitForTimeout(1800); await shot(`w10-${n}`);
    if (n === "home" || n === "approvals" || n === "spaces") await shot(`w10-${n}-full`, { fullPage: true });
  }
  await page.goto(BASE + "/app/work/ask"); await page.waitForTimeout(1200);
  const ta = page.locator("textarea").first();
  if (await ta.count()) { await ta.fill("What is our refund policy?"); await page.keyboard.press("Enter"); await page.waitForTimeout(4500); await shot("w11-ask-answer"); }
});
await step("workdetail", async () => {
  await mock("/__mock/work/seed", { email, role: "owner" }).catch(() => {});
  for (const [n, list, sel] of [["space", "/spaces", 'a[href^="/app/work/spaces/"]'], ["teammate", "/teammates", 'a[href^="/app/work/teammates/"]:not([href$="/new"])'], ["workflow", "/workflows", 'a[href^="/app/work/workflows/"]:not([href$="/new"])']]) {
    await page.goto(BASE + "/app/work" + list); await page.waitForTimeout(1500);
    const a = page.locator(sel).first();
    if (!(await a.count())) { console.log("no", n); continue; }
    await a.click(); await page.waitForTimeout(1800); await shot(`w20-${n}-detail`); await shot(`w20-${n}-detail-full`, { fullPage: true });
  }
});
await step("admin", async () => {
  await mock("/__mock/work/seed", { email, role: "owner" }).catch(() => {});
  for (const s of (phone ? ["members", "policies", "audit", "billing", "analytics", "kill"] : ["members", "groups", "domains", "sso", "slack", "policies", "audit", "billing", "analytics", "exposure", "kill"])) {
    await page.goto(`${BASE}/app/work/admin/${s}`); await page.waitForTimeout(1600); await shot(`w30-admin-${s}`);
  }
});
await step("onboarding", async () => {
  await context.close(); context = await newCtx(); page = await context.newPage(); watch(page);
  await signUp("Robin Ortega");
  await page.goto(BASE + "/app/work"); await page.waitForTimeout(1500); await shot("w40-work-cta");
  await page.goto(BASE + "/app/work/onboarding").catch(() => page.goto(BASE + "/app/work/onboarding")); await page.waitForTimeout(1500); await shot("w41-onboarding-1");
  const b = page.getByRole("button", { name: "Create team" });
  if (await b.count()) { await b.first().click(); await page.waitForTimeout(600); }
  const cn = page.getByLabel("Company name");
  if (await cn.count()) { await cn.fill("Globex Robotics"); await page.getByLabel("Work email domain").fill("globex.example"); await shot("w42-onboarding-company"); await page.getByRole("button", { name: "Create team" }).click(); await page.waitForTimeout(1500); await shot("w43-onboarding-domain"); }
  for (let i = 0; i < 4; i++) { const c = page.getByRole("button", { name: /^(continue|skip|check now)/i }).first(); if (!(await c.count())) break; await c.click(); await page.waitForTimeout(1200); await shot(`w44-onboarding-next-${i}`); }
});
await step("school", async () => {
  await context.close(); context = await newCtx(); page = await context.newPage(); watch(page);
  await signIn("admin@hermes.test", "admin-password", "/app/settings/school");
  await page.waitForTimeout(2500); await shot("s10-school-overview"); await shot("s10-school-overview-full", { fullPage: true });
  for (const tab of ["policies", "teachers", "students", "settings"]) {
    const t = page.locator(`[data-tab="${tab}"]`).first();
    if (await t.count()) { await t.click(); await page.waitForTimeout(1200); await shot(`s11-school-${tab}`); } else console.log("no tab", tab);
  }
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
