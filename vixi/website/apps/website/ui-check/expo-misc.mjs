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
    const r = await fetch(`${API}/v1/auth/signup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: (mk.email = `misc${Date.now()}@example.com`), password: "correct-horse-42", name: "Test User", device: { name: "expo", platform: "web", publicKey: "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq" } }) });
    const a = await r.json();
    mk.token = a.accessToken; const tokens = JSON.stringify({ accessToken: a.accessToken, refreshToken: a.refreshToken, deviceId: a.device.id, expiresAt: Date.now() + a.expiresIn * 1000 });
    await context.addInitScript((t) => { try { localStorage.setItem("hermes.tokens", t); } catch {} }, tokens);
  }
  // Dev builds show console.error as a LogBox toast over the bottom of the screen: keep it out of the pictures.
  await context.addInitScript(() => {
    const hide = () => { for (const el of document.querySelectorAll("body *")) { const cs = getComputedStyle(el); if (cs.position === "fixed" && /(React|Received|not supported|Warning|Error|deprecated|props?\b)/s.test(el.innerText ?? "") && /^(!|\d)/.test((el.innerText ?? "").trim()) && el.getBoundingClientRect().height < 120) el.style.display = "none"; } };
    setInterval(hide, 300);
  });
  // The mock edge does not list every header the phone client sends in its CORS preflight: answer preflights here.
  await context.route(/127\.0\.0\.1:471[01]\//, async (route) => {
    const req = route.request();
    if (req.method() !== "OPTIONS") return route.continue();
    await route.fulfill({ status: 204, headers: { "access-control-allow-origin": req.headers()["origin"] ?? "*", "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS", "access-control-allow-headers": req.headers()["access-control-request-headers"] ?? "*", "access-control-max-age": "600" } });
  });
  const page = await context.newPage();
  page.on("console", async (m) => { if (m.type() === "error" && /non-boolean attribute|does not recognize/.test(m.text())) { const a = await Promise.all(m.args().slice(1, 4).map((x) => x.jsonValue().catch(() => "?"))); console.log("ATTR", JSON.stringify(a).slice(0, 200), page.url().slice(21)); } });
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
// The Work tab only exists once the org has loaded: start at Home, then move inside the app (no full reload).
const nav = async (path, ms = 2200) => { await page.evaluate((p) => { history.pushState({}, "", p); dispatchEvent(new PopStateEvent("popstate")); }, path); await wait(ms); };
const api = async (path, init = {}) => { const r = await fetch(API + path, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${mk.token}`, ...(init.headers ?? {}) }, body: init.json ? JSON.stringify(init.json) : undefined, method: init.json ? "POST" : init.method ?? "GET" }); const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };

await step("signin", async () => {
  page = await mk(false);
  await go("/sign-in", 4000); await shot("00-signin");
  await tid("auth-email").fill("nobody@example.com"); await tid("auth-password").fill("x"); await tid("auth-submit").click(); await wait(1200); await shot("00-signin-error");
  await tid("auth-mode-signup").click(); await wait(500); await shot("00-signup");
  await tid("auth-mode-code").click(); await wait(500); await shot("00-code");
  await tid("auth-email").fill(`code${Date.now()}@example.com`); await tid("auth-submit").click(); await wait(1200); await shot("00-code-step");
  await tid("auth-mode-signin").click(); await wait(400); await tid("auth-forgot").click(); await wait(500); await shot("00-reset");
  await go("/definitely/not/a/page", 2500); await shot("01-notfound-signedout");
  await page.context().close();
});

page = await mk(true);
await step("firstrun", async () => {
  await go("/creating", 1500); await shot("02-creating");
  await wait(5000); await shot("02-creating-later");
  await go("/", 6000); await shot("03-firstrun");
  const c = tid("interest-email"); if (await c.count()) { await c.click(); await tid("interest-coding").click(); await wait(300); await shot("03-firstrun-picked"); }
});
await go("/", 5000);
for (let i = 0; i < 6; i++) {
  const b = page.getByRole("button", { name: /^(skip|continue|got it)$/i }).first();
  if (!(await b.count()) || !(await b.isVisible().catch(() => false))) break;
  await b.click().catch(() => {}); await wait(900);
}
await step("notfound", async () => { await go("/nope/nothing", 2500); await shot("04-notfound"); });

await step("work", async () => {
  await go("/work/join", 2200); await shot("10-work-join");
  console.log("work seed", JSON.stringify(await api("/__mock/work/seed", { json: { email: mk.email } })).slice(0, 120));
  await go("/", 4000);
  await nav("/work", 3000); console.log("at", page.url()); await shot("11-work"); await shot("11-work-full", { fullPage: true });
  await page.mouse.move(195, 500); await page.mouse.wheel(0, 700); await wait(500); await shot("11-work-scrolled");
  for (const p of ["/work/approvals", "/work/teammates", "/work/spaces", "/work/ask"]) { await nav(p, 2500); await shot(`12${p.replace(/\//g, "-")}`); }
  const s0 = tid("ask-suggestion-0"); if (await s0.count()) { await s0.click({ timeout: 5000 }); await wait(2500); await shot("13-work-ask-answer"); await shot("13-work-ask-answer-full", { fullPage: true }); }
  await nav("/work/spaces", 2000);
  const si = tid("spaces-input"); if (await si.count()) { await si.fill("policy"); await si.press("Enter"); await wait(1800); await shot("13-work-spaces-results"); }
  await nav("/work/teammates", 2200);
  const tm = page.locator('[data-testid^="teammate-"]').first(); if (await tm.count()) { await tm.click({ timeout: 5000 }); await wait(2500); await shot("14-work-teammate"); await shot("14-work-teammate-full", { fullPage: true }); }
});

await step("shopify", async () => {
  await go("/shopify", 2500); await shot("20-shopify-empty"); await shot("20-shopify-empty-full", { fullPage: true });
  const st = await api("/v1/shopify/connect/token", { json: { shop: "acme-demo.myshopify.com", token: "shpat_EXAMPLE_NOT_A_REAL_TOKEN" } });
  console.log("store", JSON.stringify(st).slice(0, 160));
  await go("/shopify", 2500); await shot("21-shopify");
  if (st?.id) {
    await go(`/shopify/${st.id}`, 3000); await shot("22-shopify-store"); await page.mouse.wheel(0, 600); await wait(400); await shot("22-shopify-store-2"); await page.mouse.wheel(0, 900); await wait(400); await shot("22-shopify-store-3");
    for (const p of ["launcher", "history", "agents"]) { await go(`/shopify/${p}?storeId=${st.id}`, 2500); await shot(`23-shopify-${p}`); }
  }
  await go("/shopify/connect", 2200); await shot("24-shopify-connect");
});

await step("learn", async () => {
  console.log("edu seed", JSON.stringify(await api("/__mock/edu/seed", { json: { email: mk.email, role: "student" } })));
  const ids = {};
  for (const k of ["sets", "decks", "quizzes", "notes", "plans", "classes", "assignments"]) { const r = await api(`/v1/edu/${k}`); const list = Array.isArray(r) ? r : r?.items ?? r?.[k] ?? []; ids[k] = list[0]?.id; console.log(k, Array.isArray(list) ? list.length : JSON.stringify(r).slice(0, 80), ids[k]); }
  if (ids.sets) { const d = await api(`/v1/edu/sets/${ids.sets}`); ids.decks ??= d?.decks?.[0]?.id; ids.quizzes ??= d?.quizzes?.[0]?.id; ids.notes ??= d?.notes?.[0]?.id; ids.plans ??= d?.plans?.[0]?.id ?? d?.plan?.id; console.log("from set", JSON.stringify(ids)); }
  await go("/learn/school", 2500); await shot("30-learn-school");
  await go("/learn/join", 2000); await shot("30-learn-join");
  await go("/learn/review", 2500); await shot("31-learn-review");
  if (ids.decks) { await go(`/learn/review?deckId=${ids.decks}`, 3000); await shot("31-learn-review-deck"); const b = tid("review-show"); if (await b.count()) { await b.click(); await wait(700); await shot("31-learn-review-flipped"); } }
  if (ids.quizzes) { await go(`/learn/quiz/${ids.quizzes}`, 3000); await shot("32-learn-quiz-intro"); const b = tid("quiz-start"); if (await b.count()) { await b.click(); await wait(1500); await shot("32-learn-quiz-play"); const ch = page.locator('[data-testid^="choice-"]').first(); if (await ch.count()) { await ch.click(); await wait(300); await shot("32-learn-quiz-picked"); await tid("quiz-check").click(); await wait(1200); await shot("32-learn-quiz-checked"); } } }
  if (ids.notes) { await go(`/learn/notes/${ids.notes}`, 2800); await shot("33-learn-notes"); }
  if (ids.sets) { await go(`/learn/set/${ids.sets}`, 2800); await shot("34-learn-set"); await shot("34-learn-set-full", { fullPage: true }); }
  if (ids.plans) { await go(`/learn/plan/${ids.plans}`, 2800); await shot("35-learn-plan"); }
  if (ids.classes) { await go(`/learn/class/${ids.classes}`, 2800); await shot("36-learn-class"); }
  if (ids.assignments) { await go(`/learn/assignment/${ids.assignments}`, 2800); await shot("37-learn-assignment"); }
});

const chats = (process.env.CHATS ?? "").split("|").filter(Boolean);
for (const [n, prompt] of chats.entries()) {
  try {
    await go("/session/new", 2500);
    const input = tid("composer-input").first();
    await input.fill(prompt); await wait(200);
    await tid("composer-send").first().click(); await wait(1600);
    const t0 = Date.now();
    while (Date.now() - t0 < 30000 && await tid("assistant-streaming").count()) await wait(500);
    await wait(1500); await shot(`40-chat-${n}`); await shot(`40-chat-${n}-full`, { fullPage: true });
  } catch (e) { console.log("FAIL chat", prompt, String(e).split("\n")[0]); }
}
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
