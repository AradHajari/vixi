import { open, signUp, send, OUT, BASE } from "./lib.mjs";
const phone = process.env.PHONE === "1";
const { browser, page, errors } = await open(phone ? { w: 390, h: 844, mobile: true } : { w: 1280, h: 800 });
await signUp(page);
for (const t of ["plan my week", "what is a haiku", "write some code"]) {
  await send(page, t);
  await page.waitForFunction(() => !document.querySelector('[data-status=streaming]'), null, { timeout: 30000 });
  await page.getByRole("button", { name: /new chat/i }).first().click().catch(() => {});
  await page.waitForTimeout(500);
}
const tag = phone ? "phone" : "desk";
await page.screenshot({ path: OUT + `sb-${tag}.png` });
if (!phone) {
  const row = page.locator(".ct-item").first();
  await row.hover(); await page.waitForTimeout(300);
  await page.screenshot({ path: OUT + `sb-hover-${tag}.png`, clip: { x: 60, y: 0, width: 360, height: 400 } });
  // approvals popover, attach popover
  await page.getByLabel("Message Vixi").focus();
  await page.getByTestId("approval-mode").click(); await page.waitForTimeout(400);
  await page.screenshot({ path: OUT + `pop-approvals-${tag}.png` });
  await page.keyboard.press("Escape");
  await page.locator(`button[aria-label="Attach"]`).click({ force: true }); await page.waitForTimeout(400);
  await page.screenshot({ path: OUT + `pop-attach-${tag}.png` });
  await page.keyboard.press("Escape");
}
for (const r of ["billing", "activity"]) { await page.goto(`${BASE}/app/${r}`); await page.waitForTimeout(1800); await page.screenshot({ path: OUT + `page-${r}-${tag}.png` }); }
console.log(errors.slice(0, 3));
await browser.close();
