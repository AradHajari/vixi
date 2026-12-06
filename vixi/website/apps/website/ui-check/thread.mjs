// Thread lane screenshots: chat scenarios mid-run and finished, steps expanded, cards in each state, scroll behaviour.
// UI_BASE=http://127.0.0.1:5190 UI_OUT=/path node apps/website/ui-check/thread.mjs desk|phone light|dark [steps]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-thread") + "/";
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
const box = () => page.getByLabel("Message Vixi");
const newChat = async () => { await page.goto(BASE + "/app"); await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(500); };
const send = async (text) => { await box().fill(text); await page.keyboard.press("Enter"); };
const idle = async (max = 30000) => { const t0 = Date.now(); await page.waitForTimeout(1200); while (Date.now() - t0 < max) { if (!(await page.locator('[data-role=assistant][data-status=streaming]').count())) break; await page.waitForTimeout(400); } await page.waitForTimeout(700); };
const overflow = async (n) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth })); if (o.sw > o.iw) console.log("OVERFLOW", n, JSON.stringify(o)); };
const gaps = async (n) => console.log("gaps", n, JSON.stringify(await page.evaluate(() => { const li = [...document.querySelectorAll(".ct-thread > li")]; return li.slice(1).map((el, i) => { const a = li[i].querySelector(".ct-bubble, .ct-text") ?? li[i]; const b = el.querySelector(".ct-bubble, .ct-steps, .ct-text, .vc") ?? el; return Math.round(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom); }); })));

await page.goto(BASE + "/signup");
await page.waitForTimeout(1200);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`thread${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(5000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
await box().waitFor({ timeout: 30000 });

const step = async (name, fn) => { if (!want(name)) return; try { await fn(); await overflow(name); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const run = async (name, prompt, { mid = 1800, max = 30000, after } = {}) => step(name, async () => {
  await newChat(); await send(prompt);
  await page.waitForTimeout(mid); await shot(`${name}-1-mid`);
  await idle(max); await shot(`${name}-2-end`); await gaps(name);
  if (after) await after();
});
const openSteps = async (name) => { const l = page.getByTestId("steps-line").first(); if (await l.count()) { await l.click(); await page.waitForTimeout(500); await shot(`${name}-3-steps`); const r = page.getByTestId("tool-pill").first(); if (await r.count()) { await r.locator("button").first().click(); await page.waitForTimeout(600); await shot(`${name}-4-detail`); } } };

await run("research", "research e-bikes", { after: async () => { await openSteps("research"); await page.locator("[data-role=assistant]").hover().catch(() => {}); } });
await run("browser", "book a flight to lisbon", { mid: 3500, max: 45000, after: () => openSteps("browser") });
await run("mac", "how much disk is on my mac", { after: () => openSteps("mac") });
await run("math", "show me math formatting", { after: async () => { await shot("math-3-full", { fullPage: true }); } });
await run("time", "plan my day", { mid: 2500 });
await run("cards", "show me the live cards");
await run("merge", "merge the feature branch");
await run("downloads", "organize my downloads");
await run("think", "think about what to cook tonight", { mid: 2500, after: async () => { const b = page.getByTestId("thought").locator("button").first(); if (await b.count()) { await b.click(); await page.waitForTimeout(500); await shot("think-3-open"); } } });
await run("fail", "open the broken link", { after: () => openSteps("fail") });
await run("chart", "draw a chart of my spend", { after: async () => { await openSteps("chart"); const th = page.locator(".ct-thumb").first(); if (await th.count()) { await th.click(); await page.waitForTimeout(700); await shot("chart-5-viewer"); await page.keyboard.press("Escape"); await page.waitForTimeout(400); } } });
await run("plan", "make a plan for the offsite", { mid: 2200 });
await run("code", "show python code");
const manual = async () => { await page.getByTestId("approval-mode").click(); await page.waitForTimeout(300); await page.getByTestId("mode-manual").click(); await page.waitForTimeout(300); await page.keyboard.press("Escape"); await page.waitForTimeout(300); };
await step("approval", async () => {
  await newChat(); await manual(); await send("do something dangerous"); await page.getByTestId("approval-card").waitFor({ timeout: 20000 }); await page.waitForTimeout(600); await shot("approval-1-ask");
  await page.getByTestId("approval-allow").click(); await page.waitForTimeout(350); await shot("approval-2-settling"); await idle(); await shot("approval-3-allowed");
  await newChat(); await manual(); await send("do something dangerous again"); await page.getByTestId("approval-card").waitFor({ timeout: 20000 }); await page.waitForTimeout(400);
  await page.getByTestId("approval-card").getByRole("button", { name: "Deny" }).click(); await idle(); await shot("approval-4-denied");
});
await step("payment", async () => {
  await newChat(); await manual(); await send("buy a book for $20"); await page.getByTestId("payment-card").waitFor({ timeout: 20000 }); await page.waitForTimeout(800); await shot("payment-1-ask");
  const ap = page.getByTestId("payment-approve"); if (await ap.count() && await ap.isEnabled()) { await ap.click(); await page.waitForTimeout(600); await shot("payment-2-working"); await idle(20000); await shot("payment-3-done"); }
  await newChat(); await manual(); await send("buy a lamp for $45"); await page.getByTestId("payment-card").waitFor({ timeout: 20000 }); await page.waitForTimeout(600);
  await page.getByTestId("payment-decline").click(); await idle(20000); await shot("payment-4-declined");
});
await step("swarm", async () => {
  await newChat(); await send("use helpers to test my app"); await page.waitForTimeout(3500); await shot("swarm-1-mid"); await idle(60000); await shot("swarm-2-end");
});
await step("file", async () => {
  await newChat(); await send("make a file"); await idle(); await shot("file-1-end");
});
await step("scroll", async () => {
  await newChat(); await send("deep dive into batteries"); await page.waitForTimeout(2500); await shot("scroll-1-mid");
  const sc = page.getByTestId("messages");
  const pos = () => sc.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
  await idle(60000); console.log("stuck gap at end", await pos()); await shot("scroll-2-end");
  await sc.hover(); await page.mouse.wheel(0, -900); await page.waitForTimeout(600); console.log("after wheel up gap", await pos(), "pill", await page.getByTestId("jump-latest").getAttribute("data-show")); await shot("scroll-3-up");
  await send("write a long story"); await page.waitForTimeout(3000); console.log("streaming after send gap", await pos());
  await sc.hover(); await page.mouse.wheel(0, -600); await page.waitForTimeout(1500); const g1 = await pos(); await page.waitForTimeout(1500); const g2 = await pos(); console.log("scrolled up while streaming: gap grows", g1, g2, "pill", await page.getByTestId("jump-latest").getAttribute("data-show")); await shot("scroll-4-away");
  await page.getByTestId("jump-latest").click(); await page.waitForTimeout(1200); console.log("after jump gap", await pos()); await shot("scroll-5-jumped");
  await page.keyboard.press("Escape");
});
await step("error", async () => {
  await newChat(); await send("write a long story"); await page.waitForTimeout(2500); await page.keyboard.press("Escape"); await page.waitForTimeout(1200); await shot("stopped-1");
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
