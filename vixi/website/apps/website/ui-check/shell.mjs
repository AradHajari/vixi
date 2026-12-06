// Shell lane tour: frame, sidebar, account menu, first run, empty chat, context menu, toast, drawer.
// UI_OUT=/path node apps/website/ui-check/shell.mjs [desk|phone|WIDTHxHEIGHT] [light|dark] [only,steps]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-shell") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const m = /^(\d+)x(\d+)$/.exec(form);
const vp = m ? { width: +m[1], height: +m[2] } : form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const touch = form === "phone";
const wide = vp.width >= 1024;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: touch, hasTouch: touch, deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");
const idle = async (max = 30000) => { const t0 = Date.now(); await page.waitForTimeout(1200); while (Date.now() - t0 < max) { if (!(await page.locator('[data-role=assistant][data-status=streaming]').count())) break; await page.waitForTimeout(400); } await page.waitForTimeout(600); };
const openSide = async () => { const b = page.getByTestId("sidebar-show"); if (await b.count() && await b.first().isVisible()) { await b.first().click(); await page.waitForTimeout(500); } };

await page.goto(BASE + "/signup");
await page.waitForTimeout(1200);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`shell${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(500); if (want("gate")) await shot("01-creating");
await page.getByTestId("first-run").waitFor({ timeout: 30000 }).catch(() => {});
await page.waitForTimeout(2600);
if (want("firstrun")) {
  await shot("02-firstrun");
  await page.locator('[data-interest="travel"]').click().catch(() => {}); await page.locator('[data-interest="school"]').click().catch(() => {});
  await page.waitForTimeout(500); await shot("02b-firstrun-picked");
  await page.locator('[data-interest="school"]').click().catch(() => {});
}
await page.getByTestId("first-run-skip").click().catch(() => {});
await box().waitFor({ timeout: 30000 });
await page.waitForTimeout(2600);
await step("empty", async () => {
  await shot("03-empty");
  await box().fill("Plan a weekend in Lisbon"); await page.waitForTimeout(400); await shot("03b-empty-typed"); await box().fill("");
});
await step("glide", async () => {
  await box().fill("show me math formatting"); await page.keyboard.press("Enter");
  await page.waitForTimeout(160); await shot("04-glide-a"); await page.waitForTimeout(200); await shot("04-glide-b");
  await idle(); await shot("05-chat");
  await page.locator('[data-testid="messages"]').evaluate((el) => el.scrollTo(0, 200)); await page.waitForTimeout(400); await shot("05b-chat-scrolled");
});
await step("account", async () => {
  await openSide();
  await page.getByTestId("account-button").click(); await page.waitForTimeout(450); await shot("06-account-menu");
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);
});
await step("ctx", async () => {
  await openSide();
  const row = page.locator(".side-chat").first();
  if (touch) await page.locator(".side-more").first().click(); else await row.click({ button: "right" });
  await page.waitForTimeout(450); await shot("07-context-menu");
  await page.getByTestId("ctx-delete").click(); await page.waitForTimeout(500); await shot("08-after-delete");
  const ok = page.getByRole("button", { name: /^delete/i }).last(); if (await ok.count()) { await ok.click().catch(() => {}); await page.waitForTimeout(600); await shot("09-toast"); }
});
await step("modal", async () => {
  await page.goto(BASE + "/app"); await box().waitFor(); await page.waitForTimeout(800); await openSide();
  const add = page.locator('[data-testid="app-sidebar"] button[aria-label*="workspace" i]').first();
  if (await add.count()) { await add.click(); await page.waitForTimeout(600); await shot("10-modal"); await page.keyboard.press("Escape"); await page.waitForTimeout(300); } else console.log("no workspace add");
});
await step("pages", async () => {
  await page.goto(BASE + "/app/calendar"); await page.waitForTimeout(1500); await shot("11-calendar");
  if (wide) {
    await page.getByTestId("sidebar-hide").click(); await page.waitForTimeout(120); await shot("12-side-closing"); await page.waitForTimeout(500); await shot("12b-side-closed");
    await page.goto(BASE + "/app"); await box().waitFor(); await page.waitForTimeout(1200); await shot("13-chat-side-closed");
    await page.getByTestId("sidebar-show").click(); await page.waitForTimeout(500);
  } else { await openSide(); await shot("12-drawer"); await page.keyboard.press("Escape"); }
  await page.goto(BASE + "/app/settings"); await page.waitForTimeout(1500); await shot("14-settings");
  await page.goto(BASE + "/app/nope"); await page.waitForTimeout(1200); await shot("15-notfound");
});
await step("browser", async () => {
  await page.goto(BASE + "/app"); await box().waitFor(); await page.waitForTimeout(600);
  await box().fill("book a flight to lisbon"); await page.keyboard.press("Enter");
  await page.waitForTimeout(2500); await shot("16-browser-mid"); await idle(45000); await shot("17-browser-end");
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 12), null, 1));
await browser.close();
