// Visual tour of the public marketing site (Next dev server against the mock API). Saves screenshots for review.
// UI_BASE=http://127.0.0.1:3217 UI_OUT=/path node apps/website/ui-check/site.mjs desk|phone light|dark [pages] [modes] [locale]
//   pages: comma list of names from PAGES (default: all).  modes: comma list of full,scroll,menu,chrome,lang (default: full).
//   full   = one full-page capture (the page is scrolled through first, so scroll reveals have played)
//   scroll = viewport captures at stepped scroll positions, taken while scrolling (judges sticky/pinned sections, header)
//   menu   = the open nav (phone: the sheet + one accordion; desktop: a mega menu panel)
//   chrome = header at top, header after scrolling, footer
//   lang   = the language menu open from the header and from the footer
// One headless browser at a time across lanes: take /tmp/vixi-ui-shot.lock around a run (see the lane brief).
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const BASE = process.env.UI_BASE ?? "http://127.0.0.1:3217";
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-site") + "/";
mkdirSync(OUT, { recursive: true });
const form = process.argv[2] ?? "desk";
const theme = process.argv[3] ?? "light";
const PAGES = {
  home: "/", pricing: "/pricing", downloads: "/downloads", "use-cases": "/use-cases", "use-case": "/use-cases/email",
  education: "/education", students: "/for/students", enterprise: "/enterprise", "ent-security": "/enterprise/security",
  brand: "/brand", privacy: "/privacy", terms: "/terms", status: "/status", share: "/s/demo-token", "404": "/this-page-does-not-exist",
  security: "/security", about: "/about", docs: "/docs", integrations: "/integrations", trust: "/trust", support: "/support",
  signin: "/signin",
};
const pick = (process.argv[4] && process.argv[4] !== "all" ? process.argv[4].split(",") : Object.keys(PAGES));
const modes = new Set((process.argv[5] ?? "full").split(","));
const locale = process.argv[6] ?? "";
const vp = form === "phone" ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const reduced = process.env.UI_REDUCED === "1";

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: vp, isMobile: form === "phone", hasTouch: form === "phone", deviceScaleFactor: 1, colorScheme: theme, reducedMotion: reduced ? "reduce" : "no-preference" });
await context.addInitScript((t) => { try { localStorage.setItem("hermes:theme", t); localStorage.setItem("theme", t); } catch {} }, theme);
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|favicon/.test(m.text())) errors.push(m.text().slice(0, 240)); });
const tag = `${form}-${theme}${locale ? "-" + locale : ""}${reduced ? "-reduced" : ""}`;
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}${name}-${tag}.png`, ...opts }); console.log("shot", `${name}-${tag}`); };
const height = () => page.evaluate(() => document.documentElement.scrollHeight);
const scrollTo = async (y, wait = 350) => { await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), y); await page.waitForTimeout(wait); };
/** Scroll the whole page in viewport steps so every on-enter reveal has played, then go back to the top. */
const playThrough = async () => { const h = await height(); for (let y = 0; y < h; y += Math.round(vp.height * 0.8)) await scrollTo(y, 160); await scrollTo(0, 500); };

for (const name of pick) {
  const path = PAGES[name] ?? name;
  try {
    await page.goto(BASE + (locale ? "/" + locale : "") + path, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForTimeout(1800);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) console.log("OVERFLOW-X", name, overflow + "px");
    if (modes.has("chrome")) {
      await shot(`${name}-chrome-top`, { clip: { x: 0, y: 0, width: vp.width, height: 200 } });
      await scrollTo(700, 600); await shot(`${name}-chrome-scrolled`, { clip: { x: 0, y: 0, width: vp.width, height: 200 } });
      await scrollTo(await height(), 900); await shot(`${name}-chrome-footer`);
      await scrollTo(0);
    }
    if (modes.has("scroll")) {
      const h = await height();
      const stepPx = Math.round(vp.height * (Number(process.env.UI_STEP) || 0.6));
      let i = 0;
      for (let y = 0; y < h - vp.height + stepPx && i < 60; y += stepPx, i++) { await scrollTo(y, 700); await shot(`${name}-s${String(i).padStart(2, "0")}`); }
      await scrollTo(0);
    }
    if (modes.has("full")) { await playThrough(); await shot(`${name}-full`, { fullPage: true }); }
    if (modes.has("lang")) {
      const head = page.locator('[data-language-switcher="header"] button');
      await head.click(); await page.waitForTimeout(450); await shot(`${name}-lang-header`); await page.keyboard.press("Escape");
      await scrollTo(await height(), 700);
      const foot = page.locator('[data-language-switcher="footer"] button');
      await foot.click(); await page.waitForTimeout(450); await shot(`${name}-lang-footer`); await page.keyboard.press("Escape"); await scrollTo(0);
    }
    if (modes.has("menu")) {
      if (form === "phone") {
        await page.locator('button[aria-controls="mobile-nav"]').click(); await page.waitForTimeout(200); await shot(`${name}-menu-opening`);
        await page.waitForTimeout(800); await shot(`${name}-menu-open`);
        const acc = page.locator("#mobile-nav button[aria-expanded]").first();
        if (await acc.count()) { await acc.click(); await page.waitForTimeout(600); await shot(`${name}-menu-section`); }
        await page.keyboard.press("Escape");
      } else {
        const top = page.locator("header nav button, header nav a").first();
        if (await top.count()) { await top.hover(); await page.waitForTimeout(700); await shot(`${name}-menu-open`); await page.mouse.move(700, 800); }
      }
    }
  } catch (e) { console.log("FAIL", name, String(e).split("\n")[0]); try { await shot(`FAIL-${name}`); } catch {} }
}
if (errors.length) console.log("ERRORS\n" + [...new Set(errors)].slice(0, 20).join("\n"));
await browser.close();
