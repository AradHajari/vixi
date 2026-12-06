// Pages lane screenshots (Expo web, mock API). node expo-pages.mjs light|dark [group,group]; groups: tabs,cal,settings,money,devices,auto,misc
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
const r = await fetch(`${API}/v1/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `expo${Date.now()}@example.com`, password: "correct-horse-42", name: "Test User", device: { name: "expo", platform: "web", publicKey: "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq" } }) });
const a = await r.json();
const tokens = JSON.stringify({ accessToken: a.accessToken, refreshToken: a.refreshToken, deviceId: a.device.id, expiresAt: Date.now() + a.expiresIn * 1000 });
await context.addInitScript((t) => { try { localStorage.setItem("hermes.tokens", t); } catch {} }, tokens);
await context.addInitScript(() => {
  const hide = () => { for (const el of document.querySelectorAll("body *")) { const cs = getComputedStyle(el); if (cs.position === "fixed" && /^\d+\s*\n?.*(React|not supported|Warning|Error|deprecated|cannot|recogni|props?\b)/s.test(el.innerText ?? "") && el.getBoundingClientRect().height < 120) el.style.display = "none"; } };
  setInterval(hide, 300);
});
await context.route(/127\.0\.0\.1:471[01]\//, async (route) => {
  const req = route.request();
  if (req.method() !== "OPTIONS") return route.continue();
  await route.fulfill({ status: 204, headers: { "access-control-allow-origin": req.headers()["origin"] ?? "*", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "access-control-allow-headers": req.headers()["access-control-request-headers"] ?? "*", "access-control-max-age": "600" } });
});
const page = await context.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${theme}.png`, ...opts }); console.log("shot", name); };
const tid = (id) => page.locator(`[data-testid="${id}"]`);
const wait = (ms) => page.waitForTimeout(ms);
const go = async (path, ms = 1800) => { await page.goto(BASE + path); await wait(ms); };
const step = async (name, fn) => { try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const click = async (id, ms = 700) => { const b = tid(id).first(); if (!(await b.count())) { console.log("no", id); return false; } await b.click({ force: true }); await wait(ms); return true; };
const closeSheet = async () => { const bd = page.locator('[data-testid$="-backdrop"]').last(); if (await bd.count()) await bd.click({ position: { x: 20, y: 40 }, force: true }).catch(() => {}); await wait(500); };
const scroll = async (y) => { await page.evaluate((y) => { let best = null, max = 0; for (const el of document.querySelectorAll("div")) { const d = el.scrollHeight - el.clientHeight; if (d > max && /auto|scroll/.test(getComputedStyle(el).overflowY)) { max = d; best = el; } } if (best) best.scrollTop = y; }, y); await wait(600); };
const pages = async (list) => { for (const p of list) await step(p, async () => { await go(p, 2000); await shot(`p${p.replace(/[\/?=]/g, "-")}`, { fullPage: false }); }); };

await go("/", 5000);
for (let i = 0; i < 6; i++) {
  const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) break;
  await b.click().catch(() => {}); await wait(800);
}

if (want("tabs")) {
  for (const prompt of ["show me the live cards", "research e-bikes"]) await step("seed", async () => {
    await go("/session/new", 2500);
    const input = tid("composer-input").first(); await input.fill(prompt); await wait(200);
    await tid("composer-send").first().click(); await wait(5000);
  });
  await pages(["/sessions"]);
  await step("sessions-more", async () => { if (await click("session-more-0")) { await shot("sessions-menu"); if (await click("session-rename")) { await wait(400); await shot("sessions-rename"); } await closeSheet(); } });
  await step("sessions-ws", async () => { await click("sessions-view-workspaces"); await shot("sessions-workspaces"); });
  await step("sessions-search", async () => { await go("/sessions", 1500); await tid("sessions-search").first().fill("bike"); await wait(1200); await shot("sessions-search"); });
  await pages(["/inbox", "/settings", "/connections"]);
  await step("settings-scrolled", async () => { await go("/settings", 1500); await scroll(600); await shot("settings-scrolled"); });
}
if (want("cal")) {
  await pages(["/calendar"]);
  await step("cal-views", async () => {
    for (const v of ["day", "week", "month", "agenda"]) { await click(`cal-view-${v}`, 900); await shot(`cal-${v}`); }
    await click("cal-view-3day");
    if (await click("cal-new", 900)) { await shot("cal-new-sheet"); await tid("event-title").first().fill("Dinner with Sam"); await wait(200); await click("event-save", 1500); }
    await click("cal-view-agenda", 900); await shot("cal-agenda-with");
    await click("cal-view-day", 900); await shot("cal-day-with"); await page.getByText("Dinner with Sam").last().click({ force: true }).catch(() => {}); await wait(900); await shot("cal-event-sheet"); await closeSheet();
    await click("cal-mode-today", 900); await shot("cal-today");
    await tid("today-add").first().fill("Buy milk !high"); await page.keyboard.press("Enter"); await wait(900);
    await tid("today-add").first().fill("Call the bank"); await page.keyboard.press("Enter"); await wait(900); await shot("cal-today-with");
  });
}
if (want("settings")) await pages(["/settings/account", "/settings/appearance", "/settings/credentials", "/settings/approvals", "/settings/notifications", "/settings/devices", "/settings/danger"]);
if (want("settings")) {
  await step("account-full", async () => { await go("/settings/account", 1800); await scroll(900); await shot("settings-account-2"); await click("settings-password"); await shot("password-sheet"); await closeSheet(); });
  await step("devices-scroll", async () => { await go("/settings/devices", 2000); await scroll(900); await shot("settings-devices-2"); });
  await step("danger-sheet", async () => { await go("/settings/danger", 1500); await click("delete-account"); await shot("delete-sheet"); await closeSheet(); });
}
if (want("money")) {
  await pages(["/billing", "/payments/methods", "/payments/history"]);
  await step("billing", async () => { await go("/billing", 2000); await scroll(600); await shot("billing-2"); await scroll(1400); await shot("billing-3"); if (await click("billing-choose-pro", 900)) { await shot("billing-checkout"); if (await click("billing-add-card", 900)) { await shot("billing-fake"); await click("billing-fake-visa", 1500); await shot("billing-checkout-card"); } await closeSheet(); } });
  await step("methods", async () => { await go("/payments/methods", 2000); if (await click("method-add", 900)) { await shot("methods-fake"); await click("fake-card-visa", 1500); await shot("methods-with"); } });
}
if (want("devices")) await pages(["/computers", "/computers/pair", "/computers/pair?code=ABCD-2345"]);
if (want("auto")) {
  await pages(["/automations", "/automations/new", "/activity", "/calendar-settings", "/places"]);
  await step("auto-new", async () => { await go("/automations/new?template=morning_brief", 2000); await shot("auto-new-1"); await scroll(800); await shot("auto-new-2"); await go("/automations", 2000); const a = page.locator('[data-testid^="automation-"]').first(); await a.click({ position: { x: 100, y: 20 } }); await wait(1800); await shot("auto-detail"); await scroll(1200); await shot("auto-detail-2"); });
  await step("calset", async () => { await go("/calendar-settings", 1800); await scroll(800); await shot("calset-2"); });
}
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
