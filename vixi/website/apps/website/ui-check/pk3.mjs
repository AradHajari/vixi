import { chromium } from "@playwright/test";
const BASE = "http://127.0.0.1:3350", OUT = process.env.OUT;
const pages = ["settings","connections","billing","work","files","devices","payments","activity","memory"];
const res = {};
const browser = await chromium.launch();
for (const [w,h,mobile] of [[1440,900,false],[390,844,true]]) for (const theme of ["light","dark"]) {
  const ctx = await browser.newContext({ viewport:{width:w,height:h}, isMobile:mobile, hasTouch:mobile, deviceScaleFactor:1 });
  const page = await ctx.newPage();
  await page.addInitScript((t)=>{ try{localStorage.setItem("hermes:theme",t)}catch{} }, theme);
  const email = `pk3${Date.now()}${w}${theme}@example.com`;
  await page.goto(BASE+"/signup");
  await page.getByLabel("Name").fill("Test User"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill("correct-horse-42");
  await page.getByRole("button",{name:"Create my Vixi"}).click();
  await page.getByLabel("Message Vixi").waitFor({timeout:90000});
  for (const p of pages) {
    await page.goto(BASE+"/app/"+p); await page.waitForTimeout(1800);
    const m = await page.evaluate(()=>{ const h=document.querySelector("h1"); const r=h?.getBoundingClientRect();
      const small=[...document.querySelectorAll("main *")].filter(e=>e.children.length===0&&e.textContent.trim()&&parseFloat(getComputedStyle(e).fontSize)<13).length;
      const ei=document.querySelector('.app-empty-icon svg'); const sm=[...document.querySelectorAll('main *, svg text')].filter(e=>e.children.length===0&&e.textContent.trim()&&(parseFloat(getComputedStyle(e).fontSize)*(e.closest('svg')?(e.closest('svg').getBoundingClientRect().width/ (e.closest('svg').viewBox.baseVal.width||1)):1))<12.99).map(e=>e.textContent.trim().slice(0,16)+'|'+getComputedStyle(e).fontSize);
      return { smallList:sm.slice(0,6), emptyIcon:ei&&Math.round(ei.getBoundingClientRect().width), uploadBtns:[...document.querySelectorAll('main button')].filter(b=>/upload/i.test(b.textContent)&&b.offsetParent).length, rail:[...document.querySelectorAll('.app-rail-item')].map(e=>e.textContent.trim()+(e.scrollHeight>e.clientHeight?'!':'')).join(','), x:r&&Math.round(r.left), hscroll:document.documentElement.scrollWidth>innerWidth, small, railBroken:[...document.querySelectorAll(".app-rail-item")].some(e=>e.scrollWidth>e.clientWidth) } });
    res[`${p}-${w}-${theme}`]=m;
    await page.screenshot({path:`${OUT}/${p}-${w}-${theme}.png`});
  }
  await ctx.close();
}
await browser.close();
import("node:fs").then(f=>f.writeFileSync(OUT+"/metrics.json",JSON.stringify(res,null,1)));
for (const k in res) console.log(k, JSON.stringify(res[k]));
