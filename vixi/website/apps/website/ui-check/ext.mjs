// Screenshots of the browser extension UI (popup, options, in-page indicator) from its built dist/, with chrome.* stubbed.
// Build first: (cd apps/browser-extension && node scripts/build.mjs). Then:
//   UI_OUT=/path node apps/website/ui-check/ext.mjs [light|dark] [only,shots]
// Shots: popup-off, popup-pairing, popup-on, popup-busy, popup-paused, options-off, options-on, options-welcome, overlay.
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIST = join(dirname(fileURLToPath(import.meta.url)), "../../browser-extension/dist");
const OUT = (process.env.UI_OUT ?? "/tmp/vixi-ext") + "/";
mkdirSync(OUT, { recursive: true });
const theme = process.argv[2] ?? "light";
const only = process.argv[3] ? new Set(process.argv[3].split(",")) : null;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp", ".png": "image/png" };
const ORIGIN = "http://ext.local/";

const base = { phase: "online", paused: false, deviceId: "d1", deviceName: "Chrome on Arad's MacBook", server: "https://vixi.ai", appUrl: "https://vixi.ai/app", pairing: null, instance: "running", registered: true, activity: null, error: null, connectedSince: 1 };
const STATES = {
  off: { ...base, phase: "unpaired", deviceId: null, instance: null, registered: false },
  pairing: { ...base, phase: "pairing", instance: null, registered: false, pairing: { code: "WXYZ-2345", url: "https://vixi.ai/app/connect?code=WXYZ-2345", expiresAt: 0 } },
  on: base,
  busy: { ...base, activity: { tool: "browser.click", tabTitle: "Flights to Lisbon" } },
  paused: { ...base, paused: true },
};

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ deviceScaleFactor: 2, colorScheme: theme });
  await context.route(ORIGIN + "**", (route) => {
    const path = new URL(route.request().url()).pathname;
    try { route.fulfill({ body: readFileSync(join(DIST, path)), contentType: TYPES[extname(path)] ?? "text/plain" }); } catch { route.fulfill({ status: 404, body: "" }); }
  });
  const open = async (file, state, viewport) => {
    const page = await context.newPage();
    await page.setViewportSize(viewport);
    page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 200)));
    await page.addInitScript((status) => {
      const noop = { addListener() {} };
      window.chrome = {
        runtime: { sendMessage: async () => status, onMessage: noop },
        storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: noop },
        tabs: { create: async () => {} },
      };
    }, STATES[state]);
    await page.goto(ORIGIN + file);
    await page.waitForTimeout(700);
    return page;
  };
  for (const state of Object.keys(STATES)) {
    const name = `popup-${state}`;
    if (only && !only.has(name)) continue;
    const page = await open("popup.html", state, { width: 360, height: 600 });
    await page.locator("main").screenshot({ path: `${OUT}${name}-${theme}.png` });
    console.log("shot", name);
    await page.close();
  }
  for (const [name, file, state] of [["options-off", "options.html", "off"], ["options-on", "options.html", "on"], ["options-welcome", "options.html?welcome", "off"]]) {
    if (only && !only.has(name)) continue;
    const page = await open(file, state, { width: 900, height: 900 });
    if (name === "options-on") { await page.locator("input#device-name").fill("Work laptop"); await page.locator("input#device-name").dispatchEvent("change"); await page.waitForTimeout(400); }
    await page.screenshot({ path: `${OUT}${name}-${theme}.png`, fullPage: true });
    console.log("shot", name);
    await page.close();
  }
  if (!only || only.has("overlay")) {
    const page = await context.newPage();
    await page.setViewportSize({ width: 900, height: 420 });
    await page.addInitScript(() => { window.chrome = { runtime: { sendMessage: async () => null, onMessage: { addListener() {} } }, i18n: { getUILanguage: () => "en" } }; });
    await page.goto(ORIGIN + "blank.html");
    await page.setContent(`<body style="margin:0;font:16px system-ui;background:${theme === "dark" ? "#111" : "#fff"};color:${theme === "dark" ? "#eee" : "#111"}"><p style="padding:40px">A page Vixi is working in.</p></body>`);
    await page.addScriptTag({ content: readFileSync(join(DIST, "page/overlay.js"), "utf8") });
    for (const [state, extra] of [["active", { noteKey: "emulating", noteArg: "iPhone 15" }], ["takeover", {}], ["stopped", {}], ["idle", {}]]) {
      await page.evaluate((m) => globalThis.__vixiOverlay.apply(m), { type: "vixi:overlay", op: "set", state, note: "", ...extra });
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${OUT}overlay-${state}-${theme}.png` });
      console.log("shot", `overlay-${state}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
