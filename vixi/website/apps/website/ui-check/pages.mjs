import { open, signUp, OUT, BASE } from "./lib.mjs";
const routes = (process.env.ROUTES ?? "connections,payments,devices,settings").split(",");
for (const [name, opts] of [["desk", { w: 1280, h: 800 }], ["phone", { w: 390, h: 844, mobile: true }]]) {
  const { browser, page, errors } = await open(opts);
  await signUp(page);
  for (const r of routes) {
    await page.goto(`${BASE}/app/${r}`); await page.waitForTimeout(1800);
    await page.screenshot({ path: OUT + `page-${r}-${name}.png` });
  }
  console.log(name, errors.slice(0, 3));
  await browser.close();
}
