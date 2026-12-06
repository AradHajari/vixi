// Side panel (workspace dock) check: UI_OUT=/path node apps/website/ui-check/panel.mjs [desk|phone|narrow] [light|dark]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-panel") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const vp = form === "phone" ? { width: 390, height: 844 } : form === "narrow" ? { width: 1024, height: 768 } : { width: 1440, height: 900 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
const shot = async (name) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png` }); console.log("shot", name); };
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} } };
const box = () => page.getByLabel("Message Vixi");
const toggle = () => page.locator('button[aria-pressed][data-tip]').first();
const send = async (text) => { await box().fill(text); await page.keyboard.press("Enter"); };
const idle = async (max = 45000) => { const t0 = Date.now(); await page.waitForTimeout(1200); while (Date.now() - t0 < max) { if (!(await page.locator('[data-role=assistant][data-status=streaming]').count())) break; await page.waitForTimeout(400); } await page.waitForTimeout(600); };
const dock = () => page.locator(form === "phone" ? ".ws-sheet" : ".ws-dock");

await page.goto(BASE + "/signup");
await page.waitForTimeout(1500);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`panel${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(6000);
for (let i = 0; i < 8 && !(await box().isVisible()); i++) { const b = page.getByRole("button", { name: /skip|continue|next|get started|done|start|not now|maybe later/i }).first(); if (await b.count()) await b.click().catch(() => {}); await page.waitForTimeout(700); }
try { await box().waitFor({ timeout: 20000 }); } catch (e) { await shot("FAIL-boot"); console.log("BOOT FAIL", JSON.stringify([...new Set(errors)].slice(0, 8), null, 1)); await browser.close(); process.exit(1); }
await page.waitForTimeout(1200);
console.log("fresh: dock open?", await page.locator(".ws-dock[data-open], .ws-sheet").count());
await shot("01-fresh");

await step("empty", async () => {
  if (form !== "phone") {
    const sample = () => page.evaluate(() => new Promise((res) => { const out = []; const t0 = performance.now(); const el = document.querySelector(".ws-dock"); const f = () => { out.push(Math.round(el.getBoundingClientRect().width)); performance.now() - t0 < 450 ? requestAnimationFrame(f) : res(out.filter((v, i) => i % 3 === 0).join(" ")); }; requestAnimationFrame(f); }));
    await toggle().click(); console.log("open widths:", await sample());
    await toggle().click(); console.log("close widths:", await sample());
    await page.waitForTimeout(300);
  }
  await toggle().click(); await page.waitForTimeout(120); await shot("02-empty-opening");
  await page.waitForTimeout(500); await shot("03-empty-open");
  await page.getByRole("button", { name: "Add a panel" }).click(); await page.waitForTimeout(350); await shot("04-add-menu");
  await page.keyboard.press("Escape"); await page.waitForTimeout(250);
  await dock().getByRole("button", { name: /^Notes/ }).last().click(); await page.waitForTimeout(500); await shot("05-notes");
  await page.getByRole("button", { name: "Add a panel" }).click(); await page.waitForTimeout(250);
  await dock().getByRole("menuitem", { name: /^Files/ }).click(); await page.waitForTimeout(900); await shot("06-files-empty");
  await page.getByRole("button", { name: "Add a panel" }).click(); await page.waitForTimeout(250);
  await dock().getByRole("menuitem", { name: /^Web page/ }).click(); await page.waitForTimeout(500); await shot("07-web");
  // closing every tab closes the dock
  for (let i = 0; i < 4; i++) { const x = dock().getByRole("button", { name: /^Close (?!side)/ }).first(); if (!(await x.count())) break; await x.click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(350); }
  await page.waitForTimeout(500);
  console.log("after closing all tabs: dock open?", await page.locator(".ws-dock[data-open], .ws-sheet").count());
  await shot("08-all-closed");
});

await step("browser", async () => {
  await send("book a flight to lisbon");
  await page.waitForTimeout(2200); await shot("10-browser-mid");
  await page.waitForTimeout(1500); await shot("11-browser-mid2");
  await idle();
  if (form === "phone" && !(await page.locator(".ws-sheet").count())) { await toggle().click(); await page.waitForTimeout(600); }
  await shot("12-browser-end");
  const row = dock().locator(".ws-row").nth(2);
  if (await row.count()) { await row.click(); await page.waitForTimeout(900); await shot("13-browser-step3"); }
  await page.getByRole("button", { name: "Add a panel" }).click(); await page.waitForTimeout(250);
  await dock().getByRole("menuitem", { name: /^Activity/ }).click(); await page.waitForTimeout(700); await shot("14-activity");
  const act = dock().locator(".ws-row[aria-expanded]").nth(1);
  if (await act.count()) { await act.click(); await page.waitForTimeout(700); await shot("15-activity-open"); }
  if (form === "phone") { await page.getByRole("button", { name: "Close side panel" }).click(); await page.waitForTimeout(110); await shot("16-closing"); await page.waitForTimeout(500); await shot("17-closed"); }
  else {
    await toggle().click(); await page.waitForTimeout(90); await shot("16-closing"); await page.waitForTimeout(500); await shot("17-closed");
    await toggle().click(); await page.waitForTimeout(140); await shot("18-opening"); await page.waitForTimeout(500); await shot("19-open");
  }
  await page.reload(); await box().waitFor({ timeout: 30000 }); await page.waitForTimeout(2500); await shot("20-reloaded");
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 12), null, 1));
await browser.close();
