import { open, signUp, send, OUT } from "./lib.mjs";
const phone = process.env.PHONE === "1";
const { browser, page, errors } = await open(phone ? { w: 390, h: 844, mobile: true } : { w: 1280, h: 860 });
await signUp(page);
const tag = phone ? "phone" : "desk";
await send(page, "search the web and remember this");
await page.waitForFunction(() => document.querySelector('[data-role=assistant]') && !document.querySelector('[data-role=assistant][data-status=streaming]'), null, { timeout: 40000 }).catch(() => {});
await page.waitForTimeout(800);
await page.screenshot({ path: OUT + `tl-done-${tag}.png` });
const grp = page.locator(".ct-group, [data-testid=tool-group]").first();
if (await grp.count()) { await grp.locator("button").first().click().catch(() => {}); await page.waitForTimeout(500); }
await page.locator(".ct-row button, .ct-row").first().click().catch(() => {}); await page.waitForTimeout(500);
await page.screenshot({ path: OUT + `tl-open-${tag}.png` });
await send(page, "please browse the web");
await page.waitForTimeout(1800);
await page.screenshot({ path: OUT + `tl-run-${tag}.png` });
await page.waitForTimeout(9000);
await page.screenshot({ path: OUT + `tl-browse-${tag}.png` });
console.log(errors.slice(0, 3)); await browser.close();
