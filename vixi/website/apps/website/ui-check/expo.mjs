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
  await context.addInitScript(() => {
    // LogBox wraps console.error / console.warn to raise its toast: pin both to no-ops it cannot replace.
    const noop = () => {};
    for (const k of ["error", "warn"]) Object.defineProperty(console, k, { get: () => noop, set: () => {}, configurable: false });
  });
  // The mock edge does not list every header the phone client sends in its CORS preflight: answer preflights here.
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

await step("signin", async () => {
  page = await mk(false);
  await go("/sign-in", 4000); await shot("00-signin");
  await page.context().close();
});

page = await mk(true);
await go("/", 6000);
// First-run screens (creating / what Vixi can do): move past them.
for (let i = 0; i < 6; i++) {
  const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) break;
  if (i === 0 && want("home")) await shot("01-firstrun");
  await b.click().catch(() => {}); await wait(900);
}
await step("home", async () => { await wait(800); await shot("02-home"); });

await step("composer", async () => {
  await go("/session/new", 2500); await shot("03-newchat");
  const input = tid("composer-input").first();
  await input.fill("Plan a weekend in Lisbon for two"); await wait(400); await shot("03-composer-typed");
  for (const [n, id] of [["attach", "composer-attach"], ["perm", "approval-mode"], ["model", "model-choice"]]) {
    const b = tid(id).first();
    if (await b.count() && await b.isVisible().catch(() => false)) { await b.click(); await wait(800); await shot(`04-sheet-${n}`); const bd = page.locator('[data-testid$="-backdrop"]').last(); if (await bd.count()) await bd.click({ position: { x: 20, y: 60 }, force: true }).catch(() => {}); await wait(600); }
    else console.log("no", n);
  }
});

const chats = { cards: "show me the live cards", research: "research e-bikes", browser: "book a flight to lisbon", math: "show me math formatting", time: "plan my day", merge: "merge the feature branch", pay: "buy me a coffee", approve: "delete my old files" };
for (const [name, prompt] of Object.entries(chats)) {
  if (!only || !only.has(`chat:${name}`)) continue;
  try {
    await go("/session/new", 2500);
    const input = tid("composer-input").first();
    await input.fill(prompt); await wait(200);
    await tid("composer-send").first().click(); await wait(1600); await shot(`10-${name}-mid`);
    const t0 = Date.now();
    while (Date.now() - t0 < 30000 && await tid("assistant-streaming").count()) await wait(500);
    await wait(900); await shot(`11-${name}-end`);
    await shot(`12-${name}-full`, { fullPage: true });
  } catch (e) { console.log("FAIL chat", name, String(e).split("\n")[0]); }
}

await step("drawer", async () => {
  await go("/", 2500);
  const b = tid("open-drawer").first();
  if (await b.count()) { await b.click(); await wait(700); await shot("30-drawer"); }
  else console.log("no drawer button");
});
const pages = (process.env.EXPO_PAGES ?? "/sessions,/calendar,/inbox,/settings,/connections,/billing,/knows,/computers,/payments/methods,/payments/history,/automations,/activity,/settings/account,/settings/appearance").split(",");
await step("pages", async () => {
  for (const p of pages) { await go(p, 2200); await shot(`20${p.replace(/\//g, "-")}`); }
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
