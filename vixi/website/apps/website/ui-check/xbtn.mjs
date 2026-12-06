import { open, signUp, OUT } from "./lib.mjs";
const { browser, page, errors } = await open({ w: 1280, h: 800 });
await signUp(page);
await page.getByLabel("Message Vixi").focus();
const sel = [['button[aria-label="Attach"]','x-attach'],['[data-testid=toggle-thinking]','x-think'],['[data-testid=approval-mode]','x-appr'],['[data-testid=dictate]','x-dict']];
for (const [s,n] of sel) { const l = page.locator(s).first(); if (!(await l.count())) continue; await l.hover(); await page.waitForTimeout(450); await page.screenshot({ path: OUT+n+".png", clip: { x: 330, y: 560, width: 520, height: 240 } }); }
await page.getByRole("button",{name:"Workspace"}).hover(); await page.waitForTimeout(450);
await page.screenshot({ path: OUT+"x-ws.png", clip: { x: 760, y: 0, width: 520, height: 120 } });
await page.getByRole("button",{name:"Hide chats"}).hover(); await page.waitForTimeout(450);
await page.screenshot({ path: OUT+"x-hide.png", clip: { x: 60, y: 0, width: 400, height: 120 } });
console.log(errors.slice(0,3)); await browser.close();
