// Screenshots of the desktop shell's own surfaces (notices, offline, Quick Ask, approval) at their real window sizes.
// Needs the desktop Vite dev server: cd apps/desktop && pnpm exec vite --port 5193 --strictPort
// Usage: UI_OUT=<folder> node apps/website/ui-check/native.mjs [light|dark|both] [scene,scene]
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const BASE = process.env.NATIVE_BASE ?? "http://127.0.0.1:5193";
const OUT = (process.env.UI_OUT ?? "/tmp/native-shots").replace(/\/?$/, "/");
mkdirSync(OUT, { recursive: true });
const harness = new URL("./native-harness.tsx", import.meta.url).pathname;
const HTML = `<!doctype html><html lang="en" data-theme="light" data-script="latin"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@fs${harness}"></script></body></html>`;
const SCENES = {
  "banner-connect": [1100, 360], "banner-connect-err": [1100, 360], "banner-access": [1100, 360], "banner-enroll": [720, 360], "banner-code": [1100, 520], "banner-update": [1100, 360],
  offline: [1100, 720], "offline-back": [1100, 720],
  quickask: [640, 64], "quickask-typed": [640, 64],
  approval: [460, 420], "approval-raw": [460, 420], "approval-mismatch": [460, 420], "approval-idle": [460, 420],
};
const themes = (process.argv[2] ?? "both") === "both" ? ["light", "dark"] : [process.argv[2]];
const pick = process.argv[3] ? process.argv[3].split(",") : Object.keys(SCENES);
const browser = await chromium.launch();
try {
  for (const theme of themes) for (const s of pick) {
    const [w, h] = SCENES[s];
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: theme });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log(`[${s}] pageerror: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") console.log(`[${s}] ${m.text()}`); });
    await page.route("**/__native.html*", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
    await page.goto(`${BASE}/__native.html?s=${s}&theme=${theme}`);
    await page.waitForSelector("#root > *", { timeout: 30000 });
    await page.waitForTimeout(1500);
    if (s === "quickask-typed") await page.getByLabel("Ask Vixi").fill("Summarise the PDF on my desktop");
    if (s === "approval") await page.locator("summary").click();
    if (s === "offline-back") { await page.getByRole("button", { name: "Try again" }).click(); await page.waitForTimeout(450); }
    else await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}${s}-${theme}.png` });
    await ctx.close();
  }
} finally { await browser.close(); }
