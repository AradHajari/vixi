import { open, signUp, send, OUT } from "./lib.mjs";
for (const [name, opts] of [["desk", { w: 1280, h: 800 }], ["phone", { w: 390, h: 844, mobile: true }]]) {
  const { browser, page } = await open(opts);
  await signUp(page);
  await page.screenshot({ path: OUT + `empty-${name}.png` });
  await send(page, "please browse the web");
  await page.waitForTimeout(9000);
  await page.screenshot({ path: OUT + `browse-${name}.png` });
  await browser.close();
}
