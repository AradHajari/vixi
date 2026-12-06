import { open, signUp, send } from "./lib.mjs";
const { browser, page, errors } = await open({ w: 1280, h: 800 });
await signUp(page); await send(page, "what is a haiku");
await page.waitForFunction(() => document.querySelector('[data-role=assistant][data-status=done]'), null, { timeout: 40000 });
await page.mouse.move(5, 5); await page.waitForTimeout(900);
const op = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-testid=turn-status]')).opacity);
console.log("idle", await op());
await page.locator('[data-role=assistant]').last().hover(); await page.waitForTimeout(500);
console.log("hover", await op(), errors.slice(0, 2)); await browser.close();
