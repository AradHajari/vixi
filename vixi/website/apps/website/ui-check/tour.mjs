// Visual tour of the whole signed-in app against the local mock API + shell dev server. Saves screenshots for review.
// UI_BASE=http://127.0.0.1:5190 UI_OUT=/path node apps/website/ui-check/tour.mjs [desk|phone] [light|dark] [only,steps]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-tour") + "/";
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
const newChat = async () => { await page.goto(BASE + "/app"); await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(500); };
const send = async (text) => { await box().fill(text); await page.keyboard.press("Enter"); };
const idle = async (max = 30000) => { const t0 = Date.now(); await page.waitForTimeout(1200); while (Date.now() - t0 < max) { if (!(await page.locator('[data-role=assistant][data-status=streaming]').count())) break; await page.waitForTimeout(400); } await page.waitForTimeout(600); };

await page.goto(BASE + "/signup");
await page.waitForTimeout(1500);
await shot("00-signup");
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`tour${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(250); await shot("01-creating");
await page.waitForTimeout(6000); await shot("01b-after-create");
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) { await shot("01c-onboard-" + i); await b.click().catch(() => {}); } await page.waitForTimeout(700); }
await box().waitFor({ timeout: 30000 });
await page.waitForTimeout(1500);
await shot("02-empty");

await step("composer", async () => {
  await box().fill("Plan a weekend in Lisbon for two"); await page.waitForTimeout(400); await shot("03-composer-typed");
  for (const [n, sel] of [["attach", 'button[aria-label="Attach"]'], ["perm", "[data-testid=approval-mode]"], ["model", "[data-testid=model-choice]"], ["device", "[data-testid=device-pill]"]]) {
    const b = page.locator(sel).first();
    if (await b.count()) { await b.click(); await page.waitForTimeout(450); await shot(`04-menu-${n}`); await page.keyboard.press("Escape"); await page.waitForTimeout(250); }
    else console.log("no", n);
  }
  await box().fill("");
});
const chats = [
  ["cards", "show me the live cards"], ["research", "research e-bikes"], ["browser", "book a flight to lisbon"], ["math", "show me math formatting"],
  ["time", "plan my day"], ["mac", "how much disk is on my mac"], ["merge", "merge the feature branch"], ["downloads", "organize my downloads"],
];
for (const [name, prompt] of chats) await step(name, async () => {
  await newChat(); await send(prompt);
  await page.waitForTimeout(1800); await shot(`10-${name}-mid`);
  await idle(name === "browser" ? 45000 : 30000);
  await shot(`11-${name}-end`);
  await shot(`12-${name}-full`, { fullPage: true });
  const sc = page.locator('[data-testid="chat-scroll"], .chat-scroll').first();
  if (await sc.count()) { await sc.evaluate((el) => el.scrollTo(0, 0)); await page.waitForTimeout(400); await shot(`13-${name}-top`); }
});
for (const p of ["settings", "connections", "devices", "files", "memory", "payments", "billing", "calendar", "automations", "activity"]) await step(p, async () => {
  await page.goto(BASE + "/app/" + p); await page.waitForTimeout(1800); await shot(`20-${p}`); 
});
await step("sidebar", async () => {
  await page.goto(BASE + "/app"); await page.waitForTimeout(1200);
  const menu = page.locator('button[aria-label*="menu" i], button[aria-label*="sidebar" i]').first();
  if (form === "phone" && await menu.count()) { await menu.click(); await page.waitForTimeout(500); }
  await shot("30-sidebar");
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
