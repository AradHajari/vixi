// Live cards lane: screenshots of the mock card galleries and their interaction states.
// UI_BASE=http://127.0.0.1:5196 UI_OUT=/path node apps/website/ui-check/livecards.mjs desk|phone light|dark [steps]
// Steps: g1, g2, dash, book, fb, order, guide, hold, form, job, merge, fallback
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.UI_BASE ?? "http://127.0.0.1:5190";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-cards") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const only = process.argv[4] ? new Set(process.argv[4].split(",")) : null;
const want = (k) => !only || only.has(k);
const VP = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const TALL = { width: VP.width, height: form === "phone" ? 2600 : 2200 };
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: VP, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 2, colorScheme: theme });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300)); });
const tag = `${form}-${theme}`;
const box = () => page.getByLabel("Message Vixi");
const cards = () => page.locator('[data-testid="live-card"]');
const idle = async (max = 30000) => { const t0 = Date.now(); await page.waitForTimeout(900); while (Date.now() - t0 < max) { if (!(await page.locator('[data-role=assistant][data-status=streaming]').count())) break; await page.waitForTimeout(300); } await page.waitForTimeout(700); };
const ready = async () => {
  for (let i = 0; i < 40 && !(await box().isVisible().catch(() => false)); i++) {
    const b = page.getByRole("button", { name: /^(skip|continue|next|get started|done|start|not now|maybe later)/i }).first();
    if (await b.count()) await b.click({ timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(600);
  }
  await box().waitFor({ timeout: 30000 });
};
const ask = async (text) => { await page.setViewportSize(VP); await page.goto(BASE + "/app"); await ready(); await page.waitForTimeout(400); await box().fill(text); await page.keyboard.press("Enter"); await idle(); };
const whole = async (name) => { await page.setViewportSize(VP); await page.waitForTimeout(350); await page.screenshot({ path: `${OUT}${name}-${tag}.png` }); console.log("shot", name); };
/** One card with 12 px of page around it (a tall viewport, so a long card is never cut by the thread's scroller). */
const card = async (i, name) => {
  await page.setViewportSize(TALL); await page.waitForTimeout(250);
  const c = cards().nth(i); await c.scrollIntoViewIfNeeded(); await page.waitForTimeout(350);
  const b = await c.boundingBox(); if (!b) { console.log("no card", i, name); return; }
  const y = Math.max(0, b.y - 12), h = Math.min(TALL.height - y, b.height + 24);
  await page.screenshot({ path: `${OUT}${name}-${tag}.png`, clip: { x: Math.max(0, b.x - 12), y, width: Math.min(TALL.width, b.width + 24), height: h } });
  console.log("shot", name, Math.round(b.width) + "x" + Math.round(b.height));
};
const step = async (name, fn) => { if (!want(name)) return; try { await fn(); } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await page.screenshot({ path: `${OUT}FAIL-${name}-${tag}.png` }); } catch {} } };
const act = (i, id) => cards().nth(i).locator(`[data-action-id="${id}"]`);
const hold = async (loc, ms) => { await loc.scrollIntoViewIfNeeded(); const b = await loc.boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.waitForTimeout(ms); };

await page.goto(BASE + "/signup");
await page.waitForTimeout(1200);
await page.getByLabel("Name").fill("Test User");
await page.getByLabel("Email").fill(`cards${Date.now()}@example.com`);
await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.waitForTimeout(5000);
await ready();

await step("g1", async () => {
  await ask("show me the live cards");
  await whole("g1-thread");
  for (const [i, n] of ["compare", "form", "draft", "progress", "merge"].entries()) await card(i, `g1-${n}`);
});
await step("g2", async () => {
  await ask("card gallery 2");
  await whole("g2-thread");
  for (const [i, n] of ["trip", "order", "meeting", "feedback", "guide", "media"].entries()) await card(i, `g2-${n}`);
});
await step("dash", async () => {
  await ask("dashboard card");
  await card(0, "dash-1");
  await cards().nth(0).locator('[data-testid="live-tab"]').nth(1).click(); await page.waitForTimeout(500);
  await card(0, "dash-2-tab-products");
  await cards().nth(0).locator('[data-testid="live-tab"]').nth(2).click(); await page.waitForTimeout(500);
  await card(0, "dash-3-tab-health");
  await page.setViewportSize(VP);
  await act(0, "dash_refresh").click(); await page.waitForTimeout(950);
  await page.screenshot({ path: `${OUT}dash-4-refreshing-${tag}.png` });
  await idle(); await card(0, "dash-5-refreshed");
});
await step("book", async () => {
  await ask("booking card");
  await card(0, "book-1");
  await act(0, "meet_book").click(); await page.waitForTimeout(400);
  await card(0, "book-2-error");
  await cards().nth(0).locator('[data-slot="wed-1300"]').click(); await page.waitForTimeout(400);
  await cards().nth(0).locator('[data-testid="live-seg-option"]').nth(2).click(); await page.waitForTimeout(450);
  await card(0, "book-3-picked");
  await page.setViewportSize(VP);
  await act(0, "meet_book").click(); await page.waitForTimeout(350);
  await page.screenshot({ path: `${OUT}book-4-waiting-${tag}.png` });
  await idle(); await card(0, "book-5-done");
  await whole("book-6-thread");
  await cards().nth(0).locator(".lc-chev").click(); await page.waitForTimeout(500);
  await card(0, "book-7-done-open");
});
await step("fb", async () => {
  await ask("feedback card");
  await act(0, "fb_send").click(); await page.waitForTimeout(400);
  await card(0, "fb-1-errors");
  const c = cards().nth(0);
  await c.locator('[data-testid="live-star"]').nth(3).click();
  await c.locator('[data-testid="live-slider"]').focus(); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft");
  await c.locator('[data-testid="live-seg-option"]').nth(0).click();
  await c.locator('[data-testid="live-chip"]').nth(0).click(); await c.locator('[data-testid="live-chip"]').nth(2).click();
  await c.locator('[data-testid="live-step-up"]').click();
  await c.locator("textarea").fill("The room was quiet and the breakfast was great.");
  await page.waitForTimeout(500);
  await card(0, "fb-2-filled");
  await act(0, "fb_send").click(); await idle();
  await card(0, "fb-3-sent");
});
await step("order", async () => {
  await ask("order card");
  await card(0, "order-1");
  await page.setViewportSize(VP); await page.waitForTimeout(300);
  const b = act(0, "order_cancel");
  await hold(b, 550); await page.screenshot({ path: `${OUT}order-2-holding-${tag}.png` });
  await page.mouse.up(); await page.waitForTimeout(350); await page.screenshot({ path: `${OUT}order-3-let-go-${tag}.png` });
  await page.waitForTimeout(1700);
  await act(0, "order_track").click(); await idle(); await card(0, "order-4-tracked");
  await page.setViewportSize(VP); await page.waitForTimeout(300);
  await hold(act(0, "order_cancel"), 1150); await page.mouse.up(); await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}order-5-confirmed-${tag}.png` });
  await idle(); await card(0, "order-6-cancelled");
});
await step("guide", async () => {
  await ask("guide card");
  const c = cards().nth(0);
  await c.locator('[data-testid="live-check"]').nth(1).click();
  await c.locator('[data-testid="live-accordion"] button').nth(0).click(); await page.waitForTimeout(500);
  await card(0, "guide-1-open");
  await act(0, "guide_done").click(); await idle(); await card(0, "guide-2-done");
});
await step("hold", async () => {
  await ask("show me the live cards");
  await page.setViewportSize(VP);
  const b = act(2, "send"); await b.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
  await hold(b, 600); await page.screenshot({ path: `${OUT}hold-1-holding-${tag}.png` });
  await page.waitForTimeout(600); await page.mouse.up(); await idle();
  await card(2, "hold-2-sent");
  await act(1, "create").scrollIntoViewIfNeeded();
  await cards().nth(1).locator('input[type="time"]').fill(""); await cards().nth(1).locator('input[type="number"]').fill("-5");
  await act(1, "create").click(); await page.waitForTimeout(400); await card(1, "form-1-errors");
  await cards().nth(0).locator('[data-testid="live-compare-option"] button').nth(1).click(); await idle(); await card(0, "compare-2-chosen");
  await whole("hold-3-thread");
});
await step("job", async () => {
  await page.setViewportSize(VP); await page.goto(BASE + "/app"); await ready(); await page.waitForTimeout(400);
  await box().fill("organize my downloads"); await page.keyboard.press("Enter");
  await page.waitForTimeout(2300); await page.screenshot({ path: `${OUT}job-1-running-${tag}.png` });
  await page.waitForTimeout(1500); await page.screenshot({ path: `${OUT}job-2-running-${tag}.png` });
  await idle(); await whole("job-3-done");
  await cards().nth(0).locator(".lc-chev").click(); await page.waitForTimeout(500); await card(0, "job-4-done-open");
});
await step("merge", async () => {
  await ask("merge the feature branch");
  await card(0, "merge-1");
  await page.setViewportSize(VP);
  await cards().nth(0).locator('[data-testid="live-diff-row"]').nth(0).click(); await page.waitForTimeout(600);
  await page.locator('[data-choice="both"]').nth(0).click(); await page.locator('[data-choice="theirs"]').nth(1).click(); await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}merge-2-diff-${tag}.png` });
  await page.getByRole("button", { name: "Done" }).click(); await page.waitForTimeout(400);
  await cards().nth(0).locator('[data-testid="live-diff-row"]').nth(1).click(); await page.waitForTimeout(500);
  await page.locator('[data-choice="ours"]').nth(0).click(); await page.getByRole("button", { name: "Done" }).click(); await page.waitForTimeout(400);
  await card(0, "merge-3-picked");
  await act(0, "resolve").click(); await idle(); await card(0, "merge-4-resolved");
  await page.setViewportSize(VP); await hold(act(0, "merge"), 1150); await page.mouse.up(); await idle(); await card(0, "merge-5-merged");
});
await step("debug", async () => {
  await ask("dashboard card");
  await cards().nth(0).evaluate((el) => { el.__m = 1; el.querySelector('[data-testid="live-body"]').__m = 1; el.querySelector('[data-testid="live-tabs"]').__m = 1; el.querySelector('[data-testid="live-tabs"]').parentElement.__m = 1; el.closest('[data-role=assistant]').__m = 1; window.__muts = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.removedNodes) if (n.nodeType === 1) window.__muts.push((n.className || n.tagName).toString().slice(0, 60) + " <- " + (m.target.className || m.target.tagName).toString().slice(0, 50)); }).observe(el, { childList: true, subtree: true }); });
  const probe = async (l) => console.log(l, JSON.stringify(await cards().nth(0).evaluate((el) => ({ tab: el.querySelector('[role=tab][aria-selected=true]')?.textContent, card: el.__m, body: el.querySelector('[data-testid="live-body"]').__m, shell: el.querySelector('[data-testid="live-tabs"]').parentElement.__m, tabs: el.querySelector('[data-testid="live-tabs"]').__m, turn: el.closest('[data-role=assistant]').__m, muts: window.__muts.splice(0) }))));
  await cards().nth(0).locator('[data-testid="live-tab"]').nth(2).click(); await page.waitForTimeout(100); await probe("health+100");
  await page.waitForTimeout(700); await probe("health+800");
});
console.log("errors", JSON.stringify([...new Set(errors)].slice(0, 20), null, 1));
await browser.close();
