// Shell "kit" lane visual check: modal, context menu, toggles, not-found, workspace page.
// UI_OUT=/path node apps/website/ui-check/kit.mjs [desk|phone] [light|dark] [only,steps]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-kit") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const phone = form === "phone";
const vp = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");
const openSide = async () => {
  if (await page.locator("[data-testid=app-sidebar][data-open=true]").count()) return;
  const b = page.locator('button[aria-label*="sidebar" i]:visible').first();
  if (await b.count()) { await b.click(); await page.waitForTimeout(500); }
};

await page.goto(BASE + "/signup");
await page.waitForTimeout(1500);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`kit${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(6000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
try { await box().waitFor({ timeout: 15000 }); } catch (e) { await shot("FAIL-boot"); console.log("errors", JSON.stringify(errors.slice(0, 8))); await browser.close(); process.exit(1); }
await box().fill("hello there"); await page.keyboard.press("Enter");
await page.waitForTimeout(5000);

await step("ctx", async () => {
  await openSide();
  const row = page.locator("[data-testid=session-group] li").first();
  await row.waitFor({ timeout: 8000 });
  if (phone) await row.dispatchEvent("contextmenu", { clientX: 120, clientY: 300, bubbles: true });
  else await row.click({ button: "right" });
  await page.waitForTimeout(600); await shot("10-ctx");
  if (phone) await page.locator(".menu-scrim").click({ position: { x: 100, y: 100 } }); else await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
});
await step("modal", async () => {
  await page.goto(BASE + "/app"); await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(600);
  await openSide();
  await shot("20-side");
  await page.locator("[data-testid=ws-new-icon]").click(); await page.waitForTimeout(700); await shot("21-ws-dialog");
  await page.locator("[data-testid=ws-name]").fill("Lisbon trip");
  await page.locator("[data-testid=ws-dialog-submit]").click(); await page.waitForTimeout(1800); await shot("22-ws-page");
  const more = page.locator("[data-testid=ws-menu]");
  if (await more.count()) { await more.click(); await page.waitForTimeout(500); await shot("23-ws-menu");
    await page.locator("[data-testid=ctx-delete]").click(); await page.waitForTimeout(600); await shot("25-confirm");
    await page.keyboard.press("Escape"); await page.waitForTimeout(400); }
  await page.goto(BASE + "/app"); await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(800);
  await openSide(); await shot("24-side-with-ws");
});
await step("settings", async () => {
  await page.goto(BASE + "/app/settings"); await page.waitForTimeout(1800); await shot("30-settings");
  const n = page.getByText("Notifications", { exact: true }).first();
  if (await n.count()) { await n.click(); await page.waitForTimeout(900); }
  const tg = page.locator(".toggle").first();
  if (await tg.count()) { await tg.click().catch(() => {}); await page.waitForTimeout(400); }
  await shot("31-settings-toggles");
});
await step("notfound", async () => { await page.goto(BASE + "/app/nope"); await page.waitForTimeout(1500); await shot("40-notfound"); });
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
