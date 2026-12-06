import { open, signUp, send } from "./lib.mjs";
const { browser, page } = await open();
await signUp(page);
await send(page, "write something long");
const sc = page.getByTestId("messages");
await page.waitForTimeout(2500);
await sc.hover(); await page.mouse.wheel(0, -600); await page.waitForTimeout(600);
console.log(await page.evaluate(() => { const b = document.querySelector(".ct-jump"); const el = document.querySelector("[data-testid=messages]"); return { show: b?.dataset.show, op: getComputedStyle(b).opacity, gap: el.scrollHeight - el.clientHeight - el.scrollTop, top: el.scrollTop, sh: el.scrollHeight }; }));
await browser.close();
