// Real chat on staging: text -> tools -> text, browser tool, caret/spinner sampling, screenshots.
import { open, signUp, send, sampleCarets, OUT } from "./lib.mjs";
const { browser, page, errors } = await open({ w: 1280, h: 800, video: true, tag: "live" });
console.log("signed up", (await signUp(page)).replace(/\d+/, "N"));
await send(page, "Open example.com in your browser, then search the web for one fact about it, and write two short paragraphs about what you found.");
const r = await sampleCarets(page, 80);
console.log(JSON.stringify(r), errors);
await page.screenshot({ path: OUT + "live-staging-done-desktop.png" });
await browser.close();
