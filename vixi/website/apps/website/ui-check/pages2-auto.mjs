// PAGES-2 / automations + today: screenshots against the local mock API + shell dev server.
// UI_OUT=/path node apps/website/ui-check/pages2-auto.mjs [desk|phone] [light|dark] [list,detail,form,states,today]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const MOCK = process.env.UI_MOCK ?? "http://127.0.0.1:4710";
const ROOT = (process.env.UI_OUT ?? "/tmp/vixi-pages2") + "/";
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
// Other lanes edit the same dev server: their transient compile errors must not cover these screens.
await context.addInitScript(() => { const hide = () => { const st = document.createElement("style"); st.textContent = "vite-error-overlay{display:none!important}"; document.documentElement.appendChild(st); }; if (document.documentElement) hide(); else addEventListener("DOMContentLoaded", hide); });
const page = await context.newPage();
{ const go = page.goto.bind(page); page.goto = async (u, o) => { for (let i = 0; ; i++) { try { return await go(u, o); } catch (e) { if (i >= 2) throw e; await page.waitForTimeout(1500); } } }; }
// Other lanes' mock hooks sometimes target the newest user (this one) and raise their dialogs here: send them away.
await page.addLocatorHandler(page.getByRole("button", { name: "Decline", exact: true }), async (b) => { await b.click().catch(() => {}); });
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
let dir = "automations";
const shot = async (name, opts = {}) => { mkdirSync(ROOT + dir, { recursive: true }); await page.screenshot({ path: `${ROOT}${dir}/${name}-${tag}.png`, ...opts }); console.log("shot", dir, name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");
const wait = (ms) => page.waitForTimeout(ms);

const email = `p2auto${Date.now()}@example.com`;
await page.goto(BASE + "/signup");
await wait(1500);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(email);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await wait(6000);
// The chat route belongs to another lane (and may be mid-edit): only get past onboarding, do not wait for the composer.
for (let i = 0; i < 8 && !(await box().isVisible().catch(() => false)); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); else if (i > 2) break; await wait(700); }
const hook = (path, body) => fetch(MOCK + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, ...body }) }).then((r) => r.status);

await step("list", async () => {
  await page.goto(BASE + "/app/automations"); await wait(1800); await shot("01-list");
  await page.getByRole("radio", { name: /When something happens/ }).click(); await wait(500); await shot("02-list-events");
  await page.getByTestId("automation-filter-paused").click(); await wait(400); await shot("03-list-events-paused");
  await page.getByRole("radio", { name: /Scheduled/ }).click(); await wait(500); await shot("04-list-scheduled-paused");
  await page.getByTestId("automation-filter-finished").click(); await wait(400); await shot("05-list-finished");
  await page.getByTestId("automation-filter-active").click(); await wait(400);
  if (form === "desk") { await page.getByTestId("automation-card").first().hover(); await wait(250); await shot("06-list-hover"); }
});

await step("detail", async () => {
  await page.goto(BASE + "/app/automations"); await wait(1500);
  await page.getByTestId("automation-card").first().locator("a").click(); await wait(1500);
  const id = decodeURIComponent(page.url().split("/").pop());
  console.log("hook", await hook("/__mock/time/run", { id, status: "failed" }), await hook("/__mock/time/run", { id, status: "needs_input" }), await hook("/__mock/time/run", { id, status: "ok" }));
  await wait(1200); await shot("10-detail"); await shot("11-detail-full", { fullPage: true });
  await page.getByTestId("automation-run-row").first().locator("button").first().click(); await wait(500); await shot("12-detail-run-open");
  await page.getByTestId("automation-more").click(); await wait(400); await shot("13-detail-menu"); await page.keyboard.press("Escape"); await wait(300);
  await page.getByTestId("automation-run").click(); await wait(900); await shot("14-detail-run-now");
  await page.getByTestId("automation-edit").click(); await wait(600); await shot("15-edit");
  const dlg = page.locator("dialog[open]");
  await dlg.getByText("Send results to").scrollIntoViewIfNeeded(); await wait(300); await shot("16-edit-mid");
  await dlg.getByRole("button", { name: "More options" }).click(); await wait(500);
  await dlg.getByText("Runs per day").scrollIntoViewIfNeeded(); await wait(300); await shot("17-edit-end");
  await dlg.locator("select").nth(1).selectOption("weekly"); await wait(300);
  await dlg.getByText("Time zone").scrollIntoViewIfNeeded(); await wait(400); await shot("18-edit-weekly");
});

await step("form", async () => {
  await page.goto(BASE + "/app/automations/new"); await wait(1500); await shot("20-new"); await shot("21-new-full", { fullPage: true });
  await page.goto(BASE + "/app/automations/new?template=meetingBrief"); await wait(1500); await shot("22-new-event-full", { fullPage: true });
  await page.goto(BASE + "/app/automations/new?template=invoiceEmail"); await wait(1500); await shot("23-new-email-full", { fullPage: true });
});

await step("states", async () => {
  const list = "**/v1/automations";
  await page.route(list, (r) => (r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "application/json", body: "[]" }) : r.continue()));
  await page.goto(BASE + "/app/automations"); await wait(1800); await shot("30-empty");
  await page.getByRole("radio", { name: /When something happens/ }).click(); await wait(600); await shot("31-empty-events");
  await page.unroute(list);
  await page.route(list, async (r) => { await new Promise((ok) => setTimeout(ok, 4000)); await r.continue().catch(() => {}); });
  await page.goto(BASE + "/app/automations"); await wait(1500); await shot("32-loading");
  await page.unroute(list);
  await page.route(list, (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Something went wrong on our side." } }) }));
  await page.goto(BASE + "/app/automations"); await wait(2500); await shot("33-error");
  await page.unroute(list);
});

await step("today", async () => {
  dir = "today";
  await hook("/__mock/time/reset", {});
  await page.goto(BASE + "/app/calendar"); await wait(2200);
  if (form === "phone") { await page.getByRole("radio", { name: "Today", exact: true }).click(); await wait(700); }
  const panel = page.locator(".td-panel");
  const clip = async () => { const b = await panel.boundingBox(); return { clip: { x: b.x, y: b.y, width: b.width, height: Math.min(b.height, vp.height - b.y) } }; };
  await shot("01-panel", await clip());
  if (form === "desk") { await panel.locator(".tk-row").nth(1).hover(); await wait(300); await shot("02-row-hover", await clip()); }
  await page.getByTestId("todo-add").click(); await page.getByTestId("todo-add").fill("Buy flowers"); await wait(350); await shot("03-add-focused", await clip());
  await page.keyboard.press("Enter"); await wait(1400); await shot("04-added", await clip());
  await page.mouse.move(5, 5);
  const check = panel.getByTestId("todo-check").nth(1);
  await check.click(); await wait(150); await shot("05-checked-150ms", await clip());
  await wait(500); await shot("06-checked-650ms", await clip());
  await wait(350); await shot("07-checked-1000ms", await clip());
  await panel.getByRole("button", { name: /Done today/ }).click(); await wait(500);
  await panel.locator(".td-scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight)); await wait(300); await shot("08-done-open", await clip());
  await panel.locator(".td-scroll").evaluate((el) => el.scrollTo(0, 0));
  await panel.getByRole("button", { name: "Today options" }).click(); await wait(400); await shot("09-menu", await clip());
  await page.keyboard.press("Escape");
  await panel.getByRole("radio", { name: "Work" }).click(); await wait(500); await shot("10-list-work", await clip());
  if (form === "desk") await shot("11-calendar-page");
});

console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
