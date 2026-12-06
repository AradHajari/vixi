import { open, signUp, send, sampleCarets, OUT } from "./lib.mjs";
const { browser, page, errors } = await open();
await signUp(page);
await send(page, "search the web and remember this");
const r = await sampleCarets(page);
console.log(JSON.stringify(r), errors);
await page.screenshot({ path: OUT + "caret-end.png" });
await browser.close();
