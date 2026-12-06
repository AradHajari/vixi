import { open, signUp, OUT } from "./lib.mjs";
const { browser, page, errors } = await open({ w: 1280, h: 800 });
const bad = []; page.on("response", (r) => { if (r.status() >= 500) bad.push(r.status() + " " + r.url()); });
try { await signUp(page); console.log("signup ok"); } catch (e) { console.log("signup failed", String(e).slice(0, 120)); }
await page.screenshot({ path: OUT + "staging-after.png" });
console.log(bad.slice(0, 5), errors.slice(0, 3)); await browser.close();
