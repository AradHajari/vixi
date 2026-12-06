// Screenshots for the pages/knows slice: What Vixi knows (memory + skills), file cards in chat, workspace page + sheets.
//   UI_OUT=/path node apps/website/ui-check/expo-pages-knows.mjs light|dark [only,steps]   (take /tmp/vixi-ui-shot.lock first)
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.EXPO_BASE ?? "http://localhost:8197";
const API = process.env.MOCK_API ?? "http://127.0.0.1:4710";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-expo") + "/";
mkdirSync(OUT, { recursive: true });
const theme = process.argv[2] ?? "light";
const only = process.argv[3] ? new Set(process.argv[3].split(",")) : null;
const want = (k) => !only || only.has(k);
const browser = await chromium.launch();
const errors = [];
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: theme });
const r = await fetch(`${API}/v1/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `expok${Date.now()}@example.com`, password: "correct-horse-42", name: "Test User", device: { name: "expo", platform: "web", publicKey: "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq" } }) });
const a = await r.json();
const H = { "content-type": "application/json", authorization: `Bearer ${a.accessToken}` };
const api = async (m, p, b) => (await fetch(API + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })).json().catch(() => ({}));
const w1 = (await api("POST", "/v1/workspaces", { name: "Job hunt", emoji: "💼" })).workspace;
const w2 = (await api("POST", "/v1/workspaces", { name: "Learn quantum physics", emoji: "🔬" })).workspace;
if (w1) {
  await api("PATCH", `/v1/workspaces/${w1.id}`, { goal: "Land a product design job in Toronto by March", pinned: true, kind: "jobs" });
  await api("PUT", `/v1/workspaces/${w1.id}/brief`, { brief: { summary: "Three applications are out and one interview is booked for next week. The portfolio still needs the case study on the checkout redesign.", done: ["Rewrote the CV", "Applied to Shopify, Wealthsimple and Ada"], facts: ["Prefers hybrid roles", "Salary floor is 110k"] } });
}
const tokens = JSON.stringify({ accessToken: a.accessToken, refreshToken: a.refreshToken, deviceId: a.device.id, expiresAt: Date.now() + a.expiresIn * 1000 });
await context.addInitScript((t) => { try { localStorage.setItem("hermes.tokens", t); } catch {} }, tokens);
await context.addInitScript(() => { console.error = () => {}; console.warn = () => {}; });
const page = await context.newPage();
// The running mock does not serve the instance's knowledge routes: answer them here from the mock's own sample store.
const { createKnowledgeStore } = await import("../../../packages/mock-api/src/memory.ts");
const store = createKnowledgeStore();
await page.route(/\/hermes-cloud\/(memory|skills)/, async (route) => {
  const req = route.request();
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const u = new URL(req.url());
  let b = {}; try { b = JSON.parse(req.postData() || "{}"); } catch {}
  const rep = store.call(req.method(), u.pathname.slice(u.pathname.indexOf("/hermes-cloud") + 13), u.searchParams, b);
  if (!rep) return route.fulfill({ status: 404, headers: cors, contentType: "application/json", body: JSON.stringify({ error: { code: "not_found", message: "No route" } }) });
  return route.fulfill({ status: rep.status, headers: cors, contentType: rep.contentType ?? "application/json", body: rep.raw ?? JSON.stringify(rep.body) });
});
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${theme}.png`, ...opts }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const tid = (id) => page.locator(`[data-testid="${id}"]`);
const pre = (id) => page.locator(`[data-testid^="${id}"]`);
const wait = (ms) => page.waitForTimeout(ms);
const go = async (path, ms = 2000) => { await page.goto(BASE + path); await wait(ms); };
const closeSheet = async () => { const bd = page.locator('[data-testid$="-backdrop"]').last(); if (await bd.count()) await bd.click({ position: { x: 20, y: 40 }, force: true }).catch(() => {}); await wait(500); };
const scrollTo = async (id) => { await tid(id).first().scrollIntoViewIfNeeded().catch(() => {}); await wait(300); };

await go("/", 5000);
for (let i = 0; i < 6; i++) {
  const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) break;
  await b.click().catch(() => {}); await wait(800);
}

await step("knows", async () => {
  await go("/knows", 2500); await shot("k1-memory");
  await scrollTo("knows-export-md"); await shot("k2-memory-export");
  await scrollTo("knows-reset-button"); await shot("k3-memory-reset");
  await go("/knows", 2000);
  await tid("knows-search").fill("a"); await wait(1200); await shot("k4-search");
  await tid("knows-search").fill("");
  await tid("knows-add-fact").click(); await wait(700); await shot("k5-add-fact"); await closeSheet();
  await pre("knows-node-").first().click(); await wait(1800); await shot("k6-node");
  await scrollTo("knows-node-delete"); await shot("k7-node-bottom");
  await tid("knows-node-move").click(); await wait(700); await shot("k8-move-sheet"); await closeSheet();
  await page.evaluate(() => window.scrollTo(0, 0));
  await tid("knows-edit-summary").click({ force: true }); await wait(700); await shot("k9-summary-sheet"); await closeSheet();
});
await step("skills", async () => {
  await go("/knows?tab=skills", 2500); await shot("s1-skills");
  await go("/knows/skills/productivity", 2200); await shot("s2-branch");
  await go("/knows/skills/productivity/meeting-notes", 2200); await shot("s3-leaf-learned");
  await scrollTo("knows-leaf-delete"); await shot("s4-leaf-learned-bottom");
  await go("/knows/skills/research/price-compare", 2200); await shot("s5-leaf-locked");
  const builtin = pre("knows-skill-");
  await go("/knows/skills/research", 2200); await shot("s6-branch2");
  void builtin;
});
await step("ws", async () => {
  if (!w1) { console.log("no workspace"); return; }
  await go(`/w/${w1.id}`, 2500); await shot("w1-rich");
  await shot("w1-rich-full", { fullPage: true });
  await tid("ws-menu").click(); await wait(700); await shot("w2-menu"); await closeSheet();
  await tid("ws-brief-edit").click(); await wait(700); await shot("w3-brief-edit"); await closeSheet();
  await tid("ws-menu").click(); await wait(600); await tid("ws-rename").click(); await wait(900); await shot("w4-rename"); await closeSheet();
  await tid("ws-menu").click(); await wait(600); await tid("ws-emoji").click(); await wait(900); await shot("w5-emoji"); await closeSheet();
  const add = tid("ws-todo-add");
  if (await add.count()) { await add.fill("Send the portfolio link"); await page.keyboard.press("Enter"); await wait(600); await add.fill("Prepare for the interview"); await page.keyboard.press("Enter"); await wait(900); const t = pre("ws-todo-").first(); await shot("w6-todos"); }
  await go(`/w/${w2.id}`, 2500); await shot("w7-empty");
});
await step("sheets", async () => {
  await go("/sessions", 2500);
  const seg = tid("sessions-view-workspaces");
  if (await seg.count()) { await seg.click(); await wait(700); await tid("sessions-new-workspace").click(); await wait(800); await shot("x1-new-workspace"); await closeSheet(); }
});
await step("files", async () => {
  await go("/session/new", 2500);
  const input = tid("composer-input").first();
  await input.fill("make a file"); await wait(200);
  await tid("composer-send").first().click();
  const t0 = Date.now(); await wait(2000);
  while (Date.now() - t0 < 25000 && await tid("assistant-streaming").count()) await wait(500);
  await wait(1500); await shot("f1-file-card");
  const more = tid("session-workspace-chip");
  if (await more.count()) { await more.first().click(); await wait(700); await shot("x2-chat-workspace-sheet"); const mv = tid("session-ws-move"); if (await mv.count()) { await mv.click(); await wait(900); await shot("x3-move-sheet"); } await closeSheet(); }
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
