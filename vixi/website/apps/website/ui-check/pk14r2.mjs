import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = "http://127.0.0.1:3470", OUT = process.env.OUT; mkdirSync(OUT, { recursive: true });
const MODE = process.env.MODE ?? "shots";
const vps = { "900x600": [900, 600], "720x520": [720, 520], "800x520": [800, 520], 1440: [1440, 900], 390: [390, 844], 320: [320, 640] };
const b = await chromium.launch();
async function ctxFor(w, h, theme, mobile) {
  const c = await b.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 2 });
  await c.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); } catch {} }, theme);
  const page = await c.newPage(); await page.addInitScript(() => { window.SpeechRecognition = window.webkitSpeechRecognition = class { start() {} stop() {} abort() {} addEventListener() {} }; }); page.on("load", () => {}); await page.addInitScript(() => { const st = document.createElement("style"); st.textContent = "nextjs-portal{display:none!important}"; document.addEventListener("DOMContentLoaded", () => document.head.appendChild(st)); });
  await page.goto(BASE + "/signup"); await page.getByLabel("Name").fill("T"); await page.getByLabel("Email").fill(`r${Date.now()}${Math.random().toString(36).slice(2,6)}@example.com`);
  await page.getByLabel("Password").fill("correct-horse-42"); await page.getByRole("button", { name: "Create my Vixi" }).click();
  await page.waitForURL(/\/app/, { timeout: 90000 }); await page.waitForTimeout(1500);
  if (!process.env.NOSKIP) { const sk = page.getByRole("button", { name: "Skip" }); await sk.first().waitFor({ timeout: 6000 }).catch(() => {}); if (await sk.count()) { await sk.first().click().catch(() => {}); await page.waitForTimeout(500); } }
  return { c, page };
}
// Measure effective hit box (44x44 around centre must resolve to the element itself or a descendant).
const MEASURE = () => {
  const out = [];
  const sel = 'button, a[href], [role=tab], [role=button], input:not([type=hidden]), summary, select';
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || cs.visibility === "hidden" || cs.display === "none") continue;
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    if (el.closest("[aria-hidden=true]") || el.disabled) continue;
    if (cs.position === "absolute" && el.classList.contains("sr-only")) continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const ok = (x, y) => { if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return true; const h = document.elementFromPoint(x, y); return !!h && (el.contains(h) || h.contains(el) && h !== document.body && false); };
    // width/height of the hit area: scan outwards
    const scan = (dx, dy) => { let n = 0; for (let s = 1; s <= 40; s++) { const x = cx + dx * s, y = cy + dy * s; if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) { n = s; continue; } const h = document.elementFromPoint(x, y); if (h && el.contains(h)) n = s; else break; } return n; };
    const w = scan(1, 0) + scan(-1, 0), hh = scan(0, 1) + scan(0, -1);
    const label = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("data-testid") || "").trim().slice(0, 28);
    const inline = cs.display === "inline" && el.closest("p,li,span,div") && el.tagName === "A" && el.parentElement && el.parentElement.textContent.trim().length > el.textContent.trim().length + 8;
    out.push({ tag: el.tagName.toLowerCase(), label, vis: [Math.round(r.width), Math.round(r.height)], hit: [w, hh], inline: !!inline });
  }
  return out;
};
const routes = (process.env.ROUTES ?? "app").split(",");
for (const theme of (process.env.THEMES ?? "light,dark").split(",")) for (const vp of (process.env.VPS ?? "1440,390,320").split(",")) {
  const [w, h] = vps[vp] ?? vp.split("x").map(Number); const mobile = w < 600;
  const { c, page } = await ctxFor(w, h, theme, mobile);
  if (process.env.MODE === "chat") {
    const box = page.getByLabel("Message Vixi"); await page.waitForTimeout(600); console.log("empty-composer", vp, theme, JSON.stringify((await page.evaluate(MEASURE)).filter(x=>/Dictate|Send|Stop/.test(x.label)).map(x=>x.label+x.vis+"->"+x.hit))); await box.fill("hello there");
    const m1 = await page.evaluate(MEASURE);
    await page.screenshot({ path: `${OUT}/chat-typed-${vp}-${theme}.png` });
    await page.waitForTimeout(500); const m1b = await page.evaluate(MEASURE); console.log("dbg", JSON.stringify(await page.evaluate(()=>{const b=document.querySelector("[data-testid=send]");const r=b.getBoundingClientRect();const cx=r.left+r.width/2,cy=r.top+r.height/2;const q=()=>document.elementsFromPoint(cx,cy-20)[0].tagName; const a=q(); b.style.zIndex="1"; const a2=q(); b.style.zIndex=""; b.parentElement.style.zIndex="1"; const a3=q(); return [a,a2,a3,r.top,b.dataset.on,getComputedStyle(b).pointerEvents,getComputedStyle(b,"::before").pointerEvents,getComputedStyle(b).opacity,[[0,-20],[0,20]].map(([dx,dy])=>document.elementsFromPoint(cx+dx,cy+dy).slice(0,4).map(h=>h.tagName+"."+String(h.className).slice(0,25)+":"+getComputedStyle(h).overflow))]}))); console.log("typed-settled", vp, JSON.stringify(m1b.filter(x=>/Send|Attach/.test(x.label)).map(x=>x.label+x.vis+"->"+x.hit))); await page.keyboard.press("Enter"); await page.waitForTimeout(250);
    const m2 = await page.evaluate(MEASURE);
    await page.screenshot({ path: `${OUT}/chat-stream-${vp}-${theme}.png` });
    const f = (m) => JSON.stringify(m.filter((x) => !(x.hit[0] === 0 && x.hit[1] === 0)).map((x) => `${x.tag}:${x.label}:${x.vis}->${x.hit}`));
    console.log("chat", vp, theme, "typed", f(m1)); console.log("chat", vp, theme, "streaming", f(m2));
    await c.close(); continue;
  }
  for (const r of routes) {
    await page.goto(BASE + "/" + r); await page.waitForTimeout(1800);
    const name = r.replace(/\//g, "-");
    if (MODE === "shots") await page.screenshot({ path: `${OUT}/${name}-${vp}-${theme}.png` });
    if (MODE === "hit") {
      const m = await page.evaluate(MEASURE);
      const covered = m.filter((x) => x.hit[0] === 0 && x.hit[1] === 0).length; const bad = m.filter((x) => !(x.hit[0] === 0 && x.hit[1] === 0)).filter((x) => !x.inline && (x.hit[0] < 43 || x.hit[1] < 43));
      console.log(`${r} ${vp} ${theme}: ${m.length} controls, ${bad.length} under 44 (${covered} covered/skipped)`, JSON.stringify(bad.map((x) => `${x.tag}:${x.label}:${x.vis}->${x.hit}`)));
    }
    if (MODE === "info") console.log(r, vp, theme, JSON.stringify(await page.evaluate(process.env.JS ? eval(process.env.JS) : () => 0)));
  }
  await c.close();
}
await b.close();
