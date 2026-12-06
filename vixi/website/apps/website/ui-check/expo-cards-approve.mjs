// Screenshots of the Expo phone app (apps/mobile) rendered by react-native-web against the local mock API.
//   Server: (cd apps/mobile && HERMES_API_URL=http://127.0.0.1:4710 HERMES_EDGE_URL=http://127.0.0.1:4711 npx expo start --web --port 8197)
//   EXPO_BASE=http://localhost:8197 UI_OUT=/path node apps/website/ui-check/expo.mjs light|dark [only,steps]
// Steps: signin, home, composer, chat:<name> (cards, research, browser, math, time, merge), drawer, pages. Take /tmp/vixi-ui-shot.lock first.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.EXPO_BASE ?? "http://localhost:8197";
const API = process.env.MOCK_API ?? "http://127.0.0.1:4710";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-expo") + "/";
mkdirSync(OUT, { recursive: true });
const theme = process.argv[2] ?? "light";
const only = process.argv[3] ? new Set(process.argv[3].split(",")) : null;
const want = (k) => !only || only.has(k) || [...only].some((o) => o.startsWith(k + ":"));
const browser = await chromium.launch();
const errors = [];
const mk = async (signedIn) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, colorScheme: theme });
  if (signedIn) {
    const r = await fetch(`${API}/v1/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `expo${Date.now()}@example.com`, password: "correct-horse-42", name: "Test User", device: { name: "expo", platform: "web", publicKey: "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq" } }) });
    const a = await r.json();
    const tokens = JSON.stringify({ accessToken: a.accessToken, refreshToken: a.refreshToken, deviceId: a.device.id, expiresAt: Date.now() + a.expiresIn * 1000 });
    await context.addInitScript((t) => { try { localStorage.setItem("hermes.tokens", t); } catch {} }, tokens);
  }
  // Dev builds show console.error as a LogBox toast over the bottom of the screen: keep it out of the pictures.
  await context.addInitScript(() => { console.error = () => {}; console.warn = () => {}; });
  // Hide the dev LogBox toast, and answer CORS preflights here (the mock edge does not allow the idempotency-key header).
  await context.addInitScript(() => {
    const hide = () => { for (const el of document.querySelectorAll("body *")) { const cs = getComputedStyle(el); if (cs.position === "fixed" && /^\d+\s*\n?.*(React|not supported|Warning|Error|deprecated|props?\b)/s.test(el.innerText ?? "") && el.getBoundingClientRect().height < 120) el.style.display = "none"; } };
    setInterval(hide, 300);
  });
  await context.route(/127\.0\.0\.1:471[01]\//, async (route) => {
    const req = route.request();
    if (req.method() !== "OPTIONS") return route.continue();
    await route.fulfill({ status: 204, headers: { "access-control-allow-origin": req.headers()["origin"] ?? "*", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "access-control-allow-headers": req.headers()["access-control-request-headers"] ?? "*", "access-control-max-age": "600" } });
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 300)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|shadow\*|pointerEvents|useNativeDriver/.test(m.text())) errors.push(m.text().slice(0, 240)); });
  return page;
};
let page;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${theme}.png`, ...opts }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const tid = (id) => page.locator(`[data-testid="${id}"]`);
const wait = (ms) => page.waitForTimeout(ms);
const go = async (path, ms = 1800) => { await page.goto(BASE + path); await wait(ms); };

page = await mk(true);
await go("/", 6000);
for (let i = 0; i < 6; i++) {
  const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) break;
  await b.click().catch(() => {}); await wait(900);
}
const openComposer = async () => {
  const input = tid("composer-input").first();
  if (!(await input.isVisible().catch(() => false))) { const ask = tid("home-ask").first(); if (await ask.count()) { await ask.click(); await wait(600); } }
  return tid("composer-input").first();
};
const send = async (prompt) => {
  await go("/session/new", 2500);
  let input = tid("composer-input").first();
  if (!(await input.count())) { await go("/", 2500); input = await openComposer(); }
  await input.fill(prompt); await wait(200);
  await tid("composer-send").first().click();
};
const settle = async () => { const t0 = Date.now(); while (Date.now() - t0 < 20000 && await tid("assistant-streaming").count()) await wait(500); await wait(900); };
const card = async (name, id) => { const c = tid(id).first(); if (await c.count()) { await c.scrollIntoViewIfNeeded().catch(() => {}); await wait(300); await shot(name); await c.screenshot({ path: `${OUT}${name}-card-${theme}.png` }).catch(() => {}); } else { console.log("no", id); await shot(name); } };

await step("approve", async () => {
  await send("do something dangerous"); await tid("approval-pending").first().waitFor({ timeout: 15000 });
  await wait(800); await card("10-approval-pending", "approval-pending");
  await tid("approval-approve").first().click(); await wait(700); await shot("11-approval-just-allowed");
  await settle(); await card("12-approval-allowed", "approval-approved");
});
await step("deny", async () => {
  await send("do something dangerous"); await tid("approval-pending").first().waitFor({ timeout: 15000 });
  await wait(600); await tid("approval-deny").first().click(); await settle(); await card("13-approval-denied", "approval-denied");
});
await step("pay", async () => {
  await send("buy headphones for $20"); await tid("payment-card").first().waitFor({ timeout: 15000 });
  await wait(1200); await card("20-payment-pending", "payment-card");
  await shot("21-payment-full", { fullPage: true });
  const hold = tid("payment-approve").first();
  if (await hold.count()) {
    const b = await hold.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await wait(500); await shot("22-payment-holding"); await wait(900); await page.mouse.up();
    await wait(1500); await shot("23-payment-after-hold");
    const fb = tid("fake3ds-complete").first(); if (await fb.count()) { await shot("24-fake-bank"); await fb.click(); }
    await settle(); await wait(1500); await card("25-payment-paid", "payment-card");
  }
});
await step("decline", async () => {
  await send("buy headphones for $20"); await tid("payment-card").first().waitFor({ timeout: 15000 });
  await wait(800); await tid("payment-decline").first().click(); await settle(); await card("26-payment-declined", "payment-card");
});
await step("secret", async () => {
  const tok = await page.evaluate(() => JSON.parse(localStorage.getItem("hermes.tokens")).accessToken);
  await fetch(`${API}/__mock/credential-request`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify({ service: "github", reason: "Sign in to GitHub to open your pull requests" }) }).then((r) => console.log("cred", r.status));
  await go("/inbox", 3000); await shot("29-inbox");
  await tid("cred-open-github").first().click(); await wait(900); await shot("30-secret-sheet");
  const f = tid("secret-field-username").first(); if (await f.count()) { await f.fill("me@example.com"); await tid("secret-field-password").first().fill("hunter2222"); await wait(300); await shot("31-secret-filled"); }
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
