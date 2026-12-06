import { open, signUp, send, sampleCarets, OUT } from "./lib.mjs";
const { browser, page, errors } = await open({ w: 390, h: 844, mobile: true });
await signUp(page);
await send(page, "Open example.com in your browser and tell me its title in one sentence.");
const r = await sampleCarets(page, 80);
await page.screenshot({ path: OUT + "live-staging-done-phone.png" });
console.log(JSON.stringify(r), errors);
await browser.close();
