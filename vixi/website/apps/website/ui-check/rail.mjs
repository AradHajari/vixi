import { chromium } from "@playwright/test";
const BASE="http://127.0.0.1:3350",OUT=process.env.OUT;const b=await chromium.launch();
for(const theme of ["light","dark"]){const page=await (await b.newContext({viewport:{width:1440,height:900}})).newPage();
await page.addInitScript(t=>localStorage.setItem("hermes:theme",t),theme);
await page.goto(BASE+"/signup");await page.getByLabel("Name").fill("T");await page.getByLabel("Email").fill(`r${Date.now()}@example.com`);await page.getByLabel("Password").fill("correct-horse-42");await page.getByRole("button",{name:"Create my Vixi"}).click();await page.getByLabel("Message Vixi").waitFor({timeout:90000});
await page.goto(BASE+"/app/memory");await page.waitForTimeout(1500);
console.log(theme,JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll(".app-rail-item")].map(e=>[e.textContent.trim(),e.scrollWidth>e.clientWidth,e.scrollHeight>e.clientHeight,Math.round(e.getBoundingClientRect().height)]))));
await page.screenshot({path:`${OUT}/memory-rail-1440-${theme}.png`,clip:{x:0,y:0,width:720,height:700}});}
await b.close();
