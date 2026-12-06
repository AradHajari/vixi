// Calendar lane visual check against the local mock API + shell dev server (see tour.mjs for the general tour).
// UI_OUT=/path node apps/website/ui-check/pages2-calendar.mjs [desk|phone|tablet] [light|dark] [views,nav,menu,drawer,today,states,settings]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-calendar") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const phone = form === "phone";
const vp = phone ? { width: 390, height: 844 } : form === "tablet" ? { width: 1024, height: 768 } : { width: 1440, height: 900 };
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
const settle = (ms = 700) => page.waitForTimeout(ms);
const cal = async (q = "") => { await page.goto(BASE + "/app/calendar" + q); await page.getByTestId("calendar-page").waitFor({ timeout: 30000 }); await settle(1600); };
const view = async (name) => {
  const r = page.getByRole("radiogroup", { name: "View" }).getByRole("radio", { name, exact: true });
  if (await r.count()) await r.click();
  else { await page.getByTestId("calendar-more").click(); await settle(300); await page.getByRole("menuitemradio", { name, exact: true }).click(); }
  await settle();
};

await page.goto(BASE + "/signup");
await page.waitForTimeout(1500);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`cal${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(6000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
try { await box().waitFor({ timeout: 45000 }); } catch (e) { await shot("FAIL-preamble"); console.log("preamble failed", page.url(), JSON.stringify(errors.slice(0, 6))); await browser.close(); process.exit(1); }
await page.waitForTimeout(800);

await step("views", async () => {
  await cal();
  await shot("10-default");
  for (const v of phone ? ["Day", "3 days", "Month", "Agenda"] : ["Day", "Month", "Agenda", "3 days", "Week"]) { await view(v); await shot(`11-${v.replace(" ", "").toLowerCase()}`); }
});
await step("nav", async () => {
  await cal(phone ? "?view=day" : "?view=week");
  await page.getByRole("button", { name: "Next", exact: true }).click(); await page.waitForTimeout(120); await shot("20-next-mid");
  await settle(); await shot("21-next");
  await page.getByRole("button", { name: "Previous", exact: true }).click(); await settle();
  await page.getByRole("button", { name: "Previous", exact: true }).click(); await settle(); await shot("22-prev");
  await page.getByRole("button", { name: "Today", exact: true }).click(); await settle();
});
await step("menu", async () => {
  await cal();
  await page.getByTestId("calendar-more").click(); await settle(500); await shot("30-menu");
  await page.getByTestId("changes-open").click(); await settle(900); await shot("31-changes");
  await page.keyboard.press("Escape"); await settle(400);
  if (!phone) { await page.getByTestId("quick-add").fill("Dinner with Sam Friday 7pm"); await settle(900); await shot("32-quick"); await page.getByTestId("quick-add").fill(""); }
  else { await page.getByTestId("calendar-more").click(); await settle(300); await page.getByRole("menuitem", { name: "Quick add" }).click(); await settle(500); await page.getByTestId("quick-add").fill("Dinner with Sam Friday 7pm"); await settle(900); await shot("32-quick"); }
});
await step("drawer", async () => {
  await cal(phone ? "?view=day" : "?view=week");
  await page.locator(".cal-ev", { hasText: "Design review" }).first().click(); await settle(800); await shot("40-drawer-event");
  await page.getByTestId("event-drawer").locator(".cal-sheet-body").evaluate((el) => el.scrollTo(0, el.scrollHeight)); await settle(300); await shot("41-drawer-event-end");
  await page.keyboard.press("Escape"); await settle(500);
  await page.getByTestId("new-event").click(); await settle(800); await shot("42-drawer-new");
  await page.keyboard.press("Escape"); await settle(500);
  await page.locator(".cal-ev", { hasText: "Standup" }).first().click(); await settle(800);
  const del = page.getByTestId("event-delete"); if (await del.count()) { await del.click(); await settle(700); await shot("43-scope"); await page.keyboard.press("Escape"); await settle(300); }
});
await step("today", async () => {
  await cal();
  await page.getByTestId("today-toggle").click(); await settle(900); await shot("50-today-toggled");
});
await step("states", async () => {
  const wipe = () => page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("tavix:time:")) localStorage.removeItem(k); });
  for (const v of phone ? ["agenda", "day"] : ["week", "month"]) {
    await cal(`?view=${v}`); await settle(800); await wipe();
    await page.route("**/v1/calendar/events**", async (r) => { await new Promise((ok) => setTimeout(ok, 5000)); await r.continue().catch(() => {}); });
    await page.goto(BASE + "/app/calendar?view=" + v); await page.getByTestId("calendar-page").waitFor({ timeout: 30000 }); await settle(1500); await shot(`60-loading-${v}`);
    await page.unroute("**/v1/calendar/events**"); await settle(4500);
  }
  await wipe();
  await page.route("**/v1/calendar/events**", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Something went wrong on our side." } }) }));
  await page.goto(BASE + "/app/calendar"); await page.getByTestId("calendar-page").waitFor({ timeout: 30000 }); await settle(2500); await shot("61-error");
  await page.unroute("**/v1/calendar/events**");
  await page.getByRole("button", { name: /try again|retry/i }).first().click().catch(() => {}); await settle(1500); await shot("62-after-retry");
});
await step("settings", async () => {
  await page.goto(BASE + "/app/settings"); await settle(1800);
  const tab = page.getByRole("link", { name: /calendar and todos/i }).or(page.getByRole("button", { name: /calendar and todos/i })).or(page.getByRole("tab", { name: /calendar and todos/i })).first();
  if (await tab.count()) { await tab.click(); await settle(1200); }
  await shot("70-settings");
  await page.mouse.move(vp.width * 0.7, vp.height * 0.6); await page.mouse.wheel(0, 4000); await settle(600); await shot("71-settings-end");
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
