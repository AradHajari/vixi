import { open, signUp, send, OUT } from "./lib.mjs";
const { browser, page, errors } = await open({ w: 1280, h: 800 });
await signUp(page);
for (const t of ["plan my week", "what is a haiku"]) {
  await send(page, t);
  await page.waitForFunction(() => !document.querySelector('[data-status=streaming]'), null, { timeout: 30000 });
  await page.keyboard.press("Meta+Shift+O"); await page.waitForTimeout(400);
}
const rows = page.locator('[data-testid=sessions] li button[aria-current], [data-testid=sessions] li > div > button').filter({ hasText: /plan|haiku/ });
await rows.nth(1).click(); await page.waitForTimeout(600);
await rows.nth(0).hover(); await page.waitForTimeout(350);
await page.screenshot({ path: OUT + "sb2-active-hover.png", clip: { x: 60, y: 0, width: 400, height: 330 } });
await page.locator('button[aria-label^="Delete"]').first().click(); await page.waitForTimeout(500);
await page.screenshot({ path: OUT + "modal-delete.png" });
await page.keyboard.press("Escape"); await page.waitForTimeout(400);
await page.getByTestId("conversation-menu").click().catch(() => {}); await page.waitForTimeout(400);
await page.screenshot({ path: OUT + "menu-conversation.png", clip: { x: 640, y: 0, width: 640, height: 300 } });
await page.keyboard.press("Escape");
await page.locator('button[aria-label^="Workspace"]').first().hover(); await page.waitForTimeout(900);
await page.screenshot({ path: OUT + "tooltip-workspace.png", clip: { x: 900, y: 0, width: 380, height: 160 } });
await page.locator('[aria-label="Dictate"], button[aria-label="Attach"]').first().hover(); await page.waitForTimeout(900);
await page.screenshot({ path: OUT + "tooltip-composer.png", clip: { x: 300, y: 560, width: 600, height: 240 } });
console.log(errors.slice(0, 3));
await browser.close();
