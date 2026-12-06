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

// helper "study": extra states of the study overlays (deck page + edit + import, notes edit, set tabs, graph full screen).
const email = await signUp();
await mock("/__mock/edu/seed", { email, role: "student" });
const list = async (p) => { const r = await api("GET", p); return Array.isArray(r) ? r : (r?.sets ?? r?.decks ?? r?.plans ?? []); };
const go = async (target, name, ms = 1000) => { await page.goto(`${BASE}/app?study=${target}`); await overlay().waitFor(); await page.waitForTimeout(ms); if (name) await shot(name); };
const set = (await list("/v1/edu/sets"))[0];
const detail = set ? await api("GET", `/v1/edu/sets/${set.id}`) : null;
await step("deck", async () => {
  const d = detail?.decks?.[0]; if (!d) { console.log("no deck"); return; }
  await go(`deck:${d.id}:cards`, "s10-deck-page");
  await page.getByTestId("deck-more").click(); await page.waitForTimeout(350); await shot("s11-deck-menu");
  await page.locator('[data-item="import"]').click(); await page.waitForTimeout(500);
  await page.locator("#import-text").fill("Chloroplast\tWhere photosynthesis happens\nStomata\tLeaf pores"); await shot("s12-deck-import");
  await page.keyboard.press("Escape"); await page.waitForTimeout(400);
  await page.getByTestId("deck-more").click(); await page.waitForTimeout(300);
  await page.locator('[data-item="edit"]').click(); await page.waitForTimeout(500); await shot("s13-deck-edit");
});
await step("notes", async () => {
  const n = detail?.notes?.[0]; if (!n) { console.log("no notes"); return; }
  await go(`notes:${n.id}`, "s20-notes");
  await page.getByTestId("notes-body").evaluate((el) => el.closest(".overflow-y-auto")?.scrollTo(0, 99999)); await shot("s21-notes-bottom");
  await page.getByTestId("notes-more").click(); await page.waitForTimeout(300);
  await page.locator('[data-item="edit"]').click(); await page.waitForTimeout(500); await shot("s22-notes-edit");
});
await step("set", async () => {
  if (!set) return;
  await go(`set:${set.id}:plan`, "s30-set-plan");
  await go(`set:${set.id}:chat`, "s31-set-chat");
  await go(`set:${set.id}:tests`, "s32-set-tests-empty");
  await go(`set:${set.id}:cards`, "s33-set-cards");
  await page.getByTestId("add-source").click(); await page.waitForTimeout(350); await shot("s34-set-add-source");
  await page.keyboard.press("Escape");
  await page.getByTestId("turn-into").click(); await page.waitForTimeout(350); await shot("s35-set-turn-into");
});
await step("plan", async () => {
  const p = detail?.plans?.[0]; if (!p) return;
  await go(`plan:${p.id}`, "s40-plan");
  await go(`plan:${p.id}:calendar`, "s41-plan-calendar");
});
await step("graph", async () => {
  await newChat(); await send("graph y = a sin(bx) please"); await idle();
  await cardShot("graph", "s50-graph");
  await card("graph").getByRole("button", { name: "Full screen" }).click(); await page.waitForTimeout(800); await shot("s51-graph-full");
  await page.keyboard.press("Escape"); await page.waitForTimeout(500); await shot("s52-graph-after");
});
await step("capture", async () => {
  await newChat();
  await page.locator('button[aria-label="Attach"]').first().click(); await page.waitForTimeout(400);
  const cam = page.getByRole("menuitem", { name: /phone camera/i }).first();
  if (await cam.count()) { await cam.click(); await page.waitForTimeout(1200); await shot("s60-capture"); }
  else if (set) {
    await page.keyboard.press("Escape");
    await go(`set:${set.id}:notes`, null);
    await page.getByTestId("add-source").click(); await page.waitForTimeout(350);
    await page.locator('[data-item="camera"]').click(); await page.waitForTimeout(1400); await shot("s60-capture");
  }
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 12), null, 1));
await browser.close();
