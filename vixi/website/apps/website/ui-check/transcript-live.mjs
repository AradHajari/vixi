// A coding agent's run IS a subagent: live steps in the helper row, a full transcript chat that survives a reload.
// env: DEV_SLOT, LIVE_OUT, LIVE_PHONE=1, LIVE_THEME=dark, LIVE_AGENT_CWD
import { open, login, OUT } from "./transcript-live-lib.mjs";
const phone = process.env.LIVE_PHONE === "1";
const tag = `${phone ? "phone" : "desktop"}-${process.env.LIVE_THEME ?? "light"}`;
const { browser, page } = await open({ phone, dark: process.env.LIVE_THEME === "dark" });
const shot = async (n) => { await page.screenshot({ path: `${OUT}/${tag}-${n}.png` }); console.log("shot", n); };
const body = () => page.evaluate(() => document.body.innerText);
await login(page); await page.waitForTimeout(3000);
if (phone) { await page.getByLabel(/sidebar/i).first().click({ timeout: 8000 }); await page.waitForTimeout(800); }
if (phone) { await page.getByLabel(/hide sidebar|close/i).first().click().catch(() => {}); await page.waitForTimeout(700); }
try { await page.getByLabel(/Approvals: /).click({ timeout: 5000 }); await page.getByRole("button", { name: /^Ask$/ }).or(page.getByRole("tab", { name: "Ask" })).or(page.getByText("Ask", { exact: true })).first().click({ timeout: 5000 }); await page.waitForTimeout(500); await page.keyboard.press("Escape"); } catch (e) { console.log("approvals mode not set", e.message.slice(0, 60)); }
const cwd = process.env.LIVE_AGENT_CWD ?? process.env.HOME + "/dev/vixi-root/scratch/sftr/proj";
const why = "Fix the price format";
const dir = `[[mock:tool code_delegate ${JSON.stringify({ agent: "claude-code", task: "Run ./check.sh, fix formatPrice in price.js so cents are zero padded, run ./check.sh again, then report in one sentence.", why, cwd, ...(process.env.LIVE_NODE ? { node: process.env.LIVE_NODE } : {}) })}]]`;
await page.locator("#composer").fill(dir); await page.keyboard.press("Enter");
const label = page.getByText("claude-code: " + why).first();
for (let i = 0; i < 90; i++) {
  if (await label.isVisible().catch(() => false)) break;
  const root = page.getByTestId("helper-approval-card").or(page.getByTestId("approval-card")).filter({ hasText: /Let claude-code/ });
  if (await root.first().isVisible().catch(() => false)) await root.first().getByRole("button", { name: /allow once/i }).click().catch(() => {});
  await page.waitForTimeout(1000);
}
await shot("1-tree");
const expand = async () => { const b = page.getByRole("button", { name: /show steps/i }).first(); if (await b.isVisible().catch(() => false)) await b.click().catch(() => {}); };
// live steps in the helper row, while it runs (expand the row if it is collapsed)
let live = false;
for (let i = 0; i < 240 && !live; i++) {
  const ap = page.getByTestId("helper-approval-once").first();
  if (await ap.isVisible().catch(() => false)) { await shot("2-approval"); await ap.click().catch(() => {}); }
  await expand();
  live = await page.locator(".sw-step-row").count().then((n) => n > 0).catch(() => false);
  if (!live) await page.waitForTimeout(400);
}
console.log("LIVE_STEPS_IN_ROW", live, await page.locator(".sw-step-row").allInnerTexts());
await shot("3-live-steps");
// wait for the helper to finish
for (let i = 0; i < 150; i++) {
  const ap = page.getByTestId("helper-approval-once").first();
  if (await ap.isVisible().catch(() => false)) await ap.click().catch(() => {});
  if (/\bDone\b|Finished|Completed/.test(await body()) && !(await page.locator("[data-live]").count())) break;
  await page.waitForTimeout(1500);
}
await shot("4-done");
console.log("ROW_STEPS", await page.locator(".sw-step-row").allInnerTexts());
await page.getByTestId("open-transcript").first().click({ timeout: 8000 }); await page.waitForTimeout(2500); await shot("5-transcript");
await page.mouse.move(700, 400); for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -1500); await page.waitForTimeout(600); await shot("5b-transcript-top");
const t1 = await body(); console.log("TRANSCRIPT_HAS_BRIEF", /check\.sh/.test(t1), "HAS_TOOLS", /price\.(js|ts)/.test(t1));
await page.reload(); await page.waitForTimeout(4000);
await page.getByText("claude-code: " + why).first().click({ timeout: 15000 }).catch(() => {});
await page.getByTestId("open-transcript").first().click({ timeout: 8000 }).catch(() => {}); await page.waitForTimeout(2500); await page.mouse.move(700, 400); for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -1500); await page.waitForTimeout(600); await shot("6-after-reload");
const t2 = await body(); console.log("AFTER_RELOAD_HAS_BRIEF", /check\.sh/.test(t2), "HAS_TOOLS", /price\.(js|ts)/.test(t2));
console.log(page.errors); await browser.close();
