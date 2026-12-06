// PAGES-2 lane: Activity page states (the other pages of the lane have pages2-files / -knows / -calendar / -auto).
// UI_OUT=/path node apps/website/ui-check/pages2.mjs desk|phone light|dark [content,expand,filter,scrolled,empty,loading,error]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-pages2") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");
const send = async (text) => { await box().fill(text); await page.keyboard.press("Enter"); };
const idle = async (max = 30000) => { const t0 = Date.now(); await page.waitForTimeout(1200); while (Date.now() - t0 < max) { if (!(await page.locator('[data-role=assistant][data-status=streaming]').count())) break; await page.waitForTimeout(400); } await page.waitForTimeout(600); };

await page.goto(BASE + "/signup");
await page.waitForTimeout(1500);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`p2${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(6000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
await box().waitFor({ timeout: 30000 }).catch(async (e) => { await shot("FAIL-boot"); console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 8), null, 1)); await browser.close(); throw new Error("app did not boot"); });

// A realistic account trail over three days (the mock's own trail is one raw line per request).
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const mac = { name: "Chrome on macOS", platform: "web", current: true, signedOut: false };
const trail = [
  { id: 1, at: ago(0.2), action: "auth.login", meta: { method: "password" }, device: mac },
  { id: 2, at: ago(0.6), action: "connection.connect", target: "Google Calendar" },
  { id: 3, at: ago(1.1), action: "auth.login", meta: { method: "google", newDevice: true }, device: { name: "Safari on iPhone", platform: "web", current: false, signedOut: false } },
  { id: 4, at: ago(1.5), action: "credential_request.fulfil", target: "Northwind portal", actor: "agent" },
  { id: 5, at: ago(26), action: "billing.subscribe" },
  { id: 6, at: ago(27), action: "payment.approve", actor: "agent" },
  { id: 7, at: ago(28), action: "device.revoke", device: { name: "Firefox on Windows", platform: "web", current: false, signedOut: true }, by: { name: "Chrome on macOS", current: true } },
  { id: 8, at: ago(29), action: "connection.disconnect", target: "Trello" },
  { id: 9, at: ago(52), action: "user.signup", meta: { method: "password" }, device: mac },
  { id: 10, at: ago(52.1), action: "provision.start" },
  { id: 11, at: ago(53), action: "connection.connect", target: "GitHub" },
  { id: 12, at: ago(54), action: "device.rename", meta: { name: "Work laptop" } },
];
const seed = () => page.route("**/v1/audit", (r) => r.fulfill({ json: trail }));
const open = async () => { await page.goto(BASE + "/app/activity").catch(() => page.goto(BASE + "/app/activity")); await page.waitForTimeout(1800); };

if (want("content") || want("expand") || want("filter") || want("scrolled")) {
  for (const p of ["research e-bikes", "plan my day"]) { await page.goto(BASE + "/app"); await box().waitFor(); await page.waitForTimeout(400); await send(p); await idle(); }
}
await step("content", async () => { await seed(); await open(); await shot("activity-content"); await shot("activity-content-full", { fullPage: true }); });
await step("expand", async () => { await seed(); await open(); await page.locator(".act-item > button").first().click(); await page.waitForTimeout(500); await shot("activity-expanded"); });
await step("filter", async () => { await seed(); await open(); await page.getByTestId("activity-filter-signins").click(); await page.waitForTimeout(500); await shot("activity-filter-signins"); });
await step("scrolled", async () => { await seed(); await open(); await page.locator(".act-day").nth(1).evaluate((el) => { let s = el.parentElement; while (s && getComputedStyle(s).overflowY !== "auto") s = s.parentElement; s?.scrollBy(0, el.getBoundingClientRect().top - s.getBoundingClientRect().top + 120); }); await page.waitForTimeout(500); await shot("activity-scrolled"); });
await step("loading", async () => { await page.route("**/v1/audit", async (r) => { await new Promise((ok) => setTimeout(ok, 4000)); await r.fulfill({ json: [] }); }); await page.route("**/sessions**", async (r) => { await new Promise((ok) => setTimeout(ok, 4000)); await r.continue(); }); await page.goto(BASE + "/app/activity"); await page.waitForTimeout(1200); await shot("activity-loading"); await page.unrouteAll({ behavior: "ignoreErrors" }); });
await step("error", async () => { await page.route("**/v1/audit", (r) => r.fulfill({ status: 500, json: { error: { message: "We couldn't load your account activity." } } })); await open(); await shot("activity-error"); await page.unrouteAll({ behavior: "ignoreErrors" }); });
await step("empty", async () => {
  // A fresh account with no chats: new sign-up, empty trail.
  await page.route("**/v1/audit", (r) => r.fulfill({ json: [] })); await page.route("**/sessions**", (r) => r.request().method() === "GET" && /sessions(\?|$)/.test(r.request().url()) ? r.fulfill({ json: [] }) : r.continue());
  await open(); await shot("activity-empty"); await page.unrouteAll({ behavior: "ignoreErrors" });
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
