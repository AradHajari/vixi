// Live proof of chat notifications on a DEV_SLOT stack (docs/NOTIFICATIONS.md). Needs an instance token set on the dev
// user's instance row (NOTIFY_INSTANCE_TOKEN): session reports go through control's real /internal/instance/sessions,
// control publishes session.activity over the edge, the app's notifier raises the notice.
//   DEV_SLOT=4 NOTIFY_INSTANCE_TOKEN=... LIVE_OUT=<dir> node ui-check/notify-live.mjs
import { chromium } from "@playwright/test";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";

const SLOT = Number(process.env.DEV_SLOT ?? 4);
const env = Object.fromEntries(readFileSync(new URL(`../../../.dev/env.${SLOT}`, import.meta.url), "utf8").split("\n").map((l) => l.match(/^(?:export )?([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^['"]|['"]$/g, "")]));
const BASE = `http://s${SLOT}.localhost:${18000 + 1000 * SLOT}`;
const API = `http://localhost:${18080 + 1000 * SLOT}`;
const OUT = process.env.LIVE_OUT ?? "/tmp/notify-live";
const TOKEN = process.env.NOTIFY_INSTANCE_TOKEN;
mkdirSync(OUT, { recursive: true });
const log = [];
const say = (...a) => { const l = a.join(" "); log.push(l); console.log(l); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let at = Date.now();
async function report(id, title, runState, runId = "run1") {
  at += 1000;
  const r = await fetch(`${API}/internal/instance/sessions`, { method: "POST", headers: { authorization: `Instance ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ sessions: [{ id, title, runState, runId, lastSeq: 1, lastActive: at, devices: [] }] }) });
  if (!r.ok) throw new Error(`report ${r.status} ${await r.text()}`);
}

async function login(page) {
  await page.goto(BASE + "/signin");
  await page.getByLabel("Email").fill(env.DEV_USER_EMAIL); await page.getByLabel("Password").fill(env.DEV_USER_PASSWORD);
  await page.getByRole("button", { name: /sign in|log in/i }).first().click();
  await page.waitForURL(/\/app/, { timeout: 60000 });
  await page.getByRole("button", { name: "Skip" }).click({ timeout: 8000 }).catch(() => {});
}

// The desktop path (macOS app WKWebView bridge, same notifier as the Tauri shell): every notice becomes a real browser
// Notification and is recorded.
const BRIDGE = () => {
  window.__shown = [];
  window.webkit = { messageHandlers: { vixiNotify: { postMessage: async (m) => {
    if (m.op === "authorize") return Notification.permission === "granted" || (await Notification.requestPermission()) === "granted";
    if (m.op === "show") { window.__shown.push({ title: m.title, body: m.body, path: m.path }); try { new Notification(m.title, { body: m.body, tag: m.path }); } catch (e) { window.__shown.at(-1).err = String(e); } return true; }
    return null;
  } } } };
};

async function settingsShots(browser) {
  for (const [name, opts] of [["desktop-light", { viewport: { width: 1360, height: 900 }, colorScheme: "light" }], ["desktop-dark", { viewport: { width: 1360, height: 900 }, colorScheme: "dark" }],
    ["mobile-light", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "light" }], ["mobile-dark", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "dark" }]]) {
    const ctx = await browser.newContext(opts);
    await ctx.grantPermissions(["notifications"], { origin: BASE });
    const page = await ctx.newPage();
    await login(page);
    await page.goto(BASE + "/app/settings#notifications");
    const sec = page.locator("#notifications");
    await sec.waitFor({ timeout: 30000 });
    await page.getByTestId("notify-chats").getByRole("switch").first().waitFor({ timeout: 20000 });
    await sec.scrollIntoViewIfNeeded();
    await wait(600);
    await sec.screenshot({ path: `${OUT}/settings-${name}.png` });
    say(`shot settings-${name}`);
    await ctx.close();
  }
}

async function desktopFlow(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.grantPermissions(["notifications"], { origin: BASE });
  await ctx.addInitScript(BRIDGE);
  const page = await ctx.newPage();
  await login(page);
  // Turn notifications on for this device (Settings → Notifications → This device → Continue).
  await page.goto(BASE + "/app/settings#notifications");
  await page.locator("#notify-device").click({ timeout: 30000 });
  await page.getByTestId("notify-continue").click();
  await page.waitForFunction(() => localStorage.getItem("vixi.notify.device") === "local", null, { timeout: 10000 });
  say("device notifications on (local mode)");
  await page.goto(BASE + "/app");
  await wait(2500); // socket open
  const shown = () => page.evaluate(() => window.__shown.slice());
  const id = `nt${Date.now().toString(36)}`;

  // 1. finished
  await report(`${id}-done`, "Trip plan", "running"); await wait(400);
  await report(`${id}-done`, "Trip plan", "completed"); await wait(1500);
  // 2. needs permission (the chat's own approval card)
  await report(`${id}-ok`, "Send the invoice", "running"); await wait(400);
  await report(`${id}-ok`, "Send the invoice", "waiting_for_approval"); await wait(1500);
  let s = await shown();
  say("after done + approval:", JSON.stringify(s));
  if (!s.some((x) => x.body.includes("is done") && x.path.includes(`${id}-done`))) throw new Error("no done notice");
  if (!s.some((x) => x.body.includes("needs your OK") && x.path.includes(`${id}-ok`))) throw new Error("no approval notice");
  if (s.some((x) => x.err)) throw new Error("Notification constructor failed: " + JSON.stringify(s));

  // 3. the chat on screen in a focused window: no notice.
  await page.goto(BASE + `/app?s=${encodeURIComponent(`${id}-open`)}`);
  await wait(2500);
  const focused = await page.evaluate(() => document.hasFocus());
  const before = (await shown()).length;
  await report(`${id}-open`, "Open chat", "running"); await wait(400);
  await report(`${id}-open`, "Open chat", "completed"); await wait(1500);
  say(`open chat (focused=${focused}): notices added = ${(await shown()).length - before}`);
  if (focused && (await shown()).length !== before) throw new Error("notified for the chat on screen");

  // 4. per-chat off through the chat's ⋯ menu, then a run there: no notice.
  await page.getByTestId("conversation-menu").click({ timeout: 15000 }); await wait(400);
  const item = page.getByTestId("menu-notify-chat");
  let viaMenu = false;
  if (await item.isVisible().catch(() => false)) {
    await page.screenshot({ path: `${OUT}/chat-menu.png` });
    await item.click(); viaMenu = true; await wait(800);
  }
  say(`chat menu item visible: ${viaMenu}`);
  if (!viaMenu) throw new Error("chat menu notify item not found");
  await page.goto(BASE + "/app"); await wait(2500);
  const b2 = (await shown()).length;
  await report(`${id}-open`, "Open chat", "running", "run2"); await wait(400);
  await report(`${id}-open`, "Open chat", "completed", "run2"); await wait(1500);
  say(`muted chat: notices added = ${(await shown()).length - b2}`);
  if ((await shown()).length !== b2) throw new Error("muted chat notified");
  // 5. global per-event switch: "Done" off in Settings, then a run: no notice; approval still notifies.
  await page.goto(BASE + "/app/settings#notifications");
  await page.locator("#notify-ev-done").click({ timeout: 20000 }); await wait(800);
  await page.goto(BASE + "/app"); await wait(2500);
  const b3 = (await shown()).length;
  await report(`${id}-d2`, "Another", "running"); await wait(400);
  await report(`${id}-d2`, "Another", "completed"); await wait(400);
  await report(`${id}-a2`, "Another ok", "running"); await wait(400);
  await report(`${id}-a2`, "Another ok", "waiting_for_approval"); await wait(1500);
  const added = (await shown()).slice(b3);
  say(`done off: added ${JSON.stringify(added)}`);
  if (added.length !== 1 || !added[0].body.includes("needs your OK")) throw new Error("event switch not applied");
  // restore
  await page.goto(BASE + "/app/settings#notifications");
  await page.locator("#notify-ev-done").click({ timeout: 20000 }); await wait(800);
  await ctx.close();
}

// The web path: control's web push payload, delivered to the real service worker (/sw.js) through CDP.
async function webPushFlow(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.grantPermissions(["notifications"], { origin: BASE });
  const page = await ctx.newPage();
  await login(page);
  await page.evaluate(async () => { await navigator.serviceWorker.register("/sw.js", { scope: "/" }); await navigator.serviceWorker.ready; });
  const cdp = await ctx.newCDPSession(page);
  const regs = [];
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => regs.push(...e.registrations));
  await cdp.send("ServiceWorker.enable");
  await wait(800);
  const reg = regs.find((r) => r.scopeURL.startsWith(BASE));
  if (!reg) throw new Error("no sw registration");
  for (const [kind, body, sid] of [["session_done", "A chat is done", "wp-done"], ["session_input", "A chat needs your OK to continue", "wp-ok"]]) {
    await cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(BASE).origin, registrationId: reg.registrationId,
      data: JSON.stringify({ title: "Vixi AI", body, url: `/app?s=${sid}`, kind, data: { sessionId: sid, runId: "r1" } }) });
  }
  await wait(2000);
  say("sw registration:", JSON.stringify(reg));
  const notes = await page.evaluate(async () => (await (await navigator.serviceWorker.getRegistration("/")).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, url: n.data?.url })));
  say("service worker notifications:", JSON.stringify(notes));
  if (notes.length !== 2) throw new Error("web push notices missing");
  await ctx.close();
}

// Full Chromium (new headless): the headless shell has no notification store for service workers.
const browser = await chromium.launch({ channel: "chromium" });
try {
  await desktopFlow(browser);
  await webPushFlow(browser);
  await settingsShots(browser);
  say("ALL OK");
} finally {
  writeFileSync(`${OUT}/notify-live.log`, log.join("\n") + "\n");
  await browser.close();
}
