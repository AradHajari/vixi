// Thread states the tour does not reach: every gallery card, chart, plan, failed step, helpers (swarm), an approval and the
// payment flow. Same env/args as tour.mjs: UI_OUT=dir node apps/website/ui-check/extra-states.mjs desk|phone light|dark [only,steps]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-extra") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk", theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); };
const box = () => page.getByLabel("Message Vixi");
const newChat = async () => { await page.goto(BASE + "/app"); await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(500); };
const send = async (text) => { await box().fill(text); await page.keyboard.press("Enter"); };
const idle = async (max = 30000) => { const t0 = Date.now(); await page.waitForTimeout(1200); while (Date.now() - t0 < max) { if (!(await page.locator('[data-role=assistant][data-status=streaming]').count())) break; await page.waitForTimeout(400); } await page.waitForTimeout(800); };

await page.goto(BASE + "/signup"); await page.waitForTimeout(1200);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`extra${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(6000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
await box().waitFor({ timeout: 30000 });

const chats = [
  ["gallery2", "card gallery 2"], ["dashboard", "dashboard card"], ["booking", "booking card"], ["order", "order card"], ["feedback", "feedback card"],
  ["guide", "guide card"], ["media", "media card"], ["chart", "draw a chart"], ["plan", "make a plan"], ["failed", "broken link"], ["swarm", "use helpers to test my app"],
];
for (const [name, prompt] of chats) {
  if (only && !only.has(name)) continue;
  try {
    await newChat(); await send(prompt);
    await page.waitForTimeout(2500); if (name === "swarm") await shot(`x-${name}-mid`);
    await idle(name === "swarm" ? 60000 : 30000);
    await shot(`x-${name}-end`);
    await shot(`x-${name}-full`, { fullPage: true });
    const sc = page.locator('[data-testid="chat-scroll"], .chat-scroll, .ct-scroll').first();
    if (await sc.count()) {
      const h = await sc.evaluate((el) => el.scrollHeight);
      for (let y = 0, i = 0; y < h && i < 6; y += vp.height - 200, i++) { await sc.evaluate((el, y) => el.scrollTo(0, y), y); await page.waitForTimeout(300); await shot(`x-${name}-s${i}`); }
    }
  } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); }
}
if (!only || only.has("approval")) {
  try {
    await newChat();
    await page.getByTestId("approval-mode").click(); await page.waitForTimeout(300);
    await page.getByRole("button", { name: /^Ask/ }).first().click().catch(async () => { await page.getByText("Ask", { exact: true }).first().click(); });
    await page.keyboard.press("Escape");
    await send("dangerous: delete the build folder"); await page.waitForTimeout(5000); await shot("x-approval");
  } catch (e) { console.log("FAIL approval", String(e).split("\n")[0]); }
}
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
