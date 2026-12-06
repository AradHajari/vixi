import { open, signUp, OUT } from "./lib.mjs";
const { browser, page, errors } = await open({ w: 1280, h: 800 });
await signUp(page);
await page.getByTestId("toggle-thinking").click();
await page.getByTestId("approval-mode").click(); await page.waitForTimeout(60);
await page.screenshot({ path: OUT+"x-pop-mid.png", clip: { x: 330, y: 380, width: 640, height: 420 } });
await page.waitForTimeout(400);
await page.screenshot({ path: OUT+"x-pop-end.png", clip: { x: 330, y: 380, width: 640, height: 420 } });
console.log(errors.slice(0,3)); await browser.close();
