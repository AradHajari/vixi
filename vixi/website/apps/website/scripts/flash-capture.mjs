// Captures the page as a CDP screencast while navigating Settings -> chat (client-side), and reports blank frames.
// Usage: node scripts/flash-capture.mjs <baseUrl> <outDir> [--theme dark|light] [--phone] [--cpu 4] [--cold]
import { chromium } from "@playwright/test";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { PNG } = require("playwright-core/lib/utilsBundle");

const [base, out] = process.argv.slice(2);
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : (process.argv[i + 1] ?? true); };
const theme = arg("theme", "dark"), phone = process.argv.includes("--phone"), cpu = Number(arg("cpu", 1)), cold = process.argv.includes("--cold");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ colorScheme: theme, viewport: phone ? { width: 390, height: 844 } : { width: 1360, height: 860 }, deviceScaleFactor: 1, hasTouch: phone, isMobile: phone });
const page = await ctx.newPage();
const email = `flash-${Date.now()}@example.com`;
await page.goto(`${base}/signup`);
await page.getByLabel("Name").fill("Flash Test"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill("correct-horse-42");
await page.getByRole("button", { name: "Create my Vixi" }).click();
await page.getByTestId("composer").or(page.getByRole("textbox").first()).first().waitFor({ timeout: 60000 });
await page.waitForTimeout(1500);
await page.evaluate((t) => { try { localStorage.setItem("theme", t); } catch {} }, theme);

const cdp = await ctx.newCDPSession(page);
if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
let frames = [];
cdp.on("Page.screencastFrame", async (f) => { frames.push({ t: f.metadata.timestamp * 1000, data: f.data }); await cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {}); });

async function nav(label, go, settle = 1200) {
  frames = [];
  await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: phone ? 390 : 680, maxHeight: phone ? 844 : 430 });
  await page.waitForTimeout(300);
  const t0 = Date.now();
  await go();
  await page.waitForTimeout(settle);
  await cdp.send("Page.stopScreencast");
  return analyse(label, frames.slice(), t0);
}
function stats(buf) {
  const p = PNG.sync.read(Buffer.from(buf, "base64")); let sum = 0, n = 0, min = 255, max = 0;
  for (let i = 0; i < p.data.length; i += 4 * 7) { const l = (p.data[i] + p.data[i + 1] + p.data[i + 2]) / 3; sum += l; n++; if (l < min) min = l; if (l > max) max = l; }
  return { mean: sum / n, range: max - min };
}
let results = [];
function analyse(label, fr, t0) {
  const rows = fr.map((f, i) => ({ i, t: f.t, ...stats(f.data), data: f.data }));
  // Page background luminance (steady state at the end); a blank frame is near-uniform AND much darker/lighter than the steady page.
  const ref = rows[rows.length - 1];
  const bad = rows.filter((r) => r.range < 4);
  let worst = 0;
  rows.forEach((r, i) => { if (bad.includes(r)) { const next = rows[i + 1]?.t ?? r.t + 16; worst = Math.max(worst, next - r.t); } });
  const dir = `${out}/${label}`; mkdirSync(dir, { recursive: true });
  rows.forEach((r) => writeFileSync(`${dir}/${String(r.i).padStart(3, "0")}${bad.includes(r) ? "-BLANK" : ""}.png`, Buffer.from(r.data, "base64")));
  const res = { label, frames: rows.length, blankFrames: bad.length, blankMs: Math.round(worst), refMean: Math.round(ref.mean), means: rows.map((r) => Math.round(r.mean)).join(",") };
  results.push(res); console.log(JSON.stringify(res));
  return res;
}

const clickAcct = async (name) => {
  const show = page.getByTestId("sidebar-show").filter({ visible: true });
  if (await show.count() && (await show.first().getAttribute("aria-expanded")) === "false") { await show.first().click(); await page.waitForTimeout(400); }
  await page.getByTestId("account-button").filter({ visible: true }).first().click();
  await page.getByTestId("account-menu").getByRole("menuitem", { name, exact: true }).click();
};
const home = async () => { await page.getByRole("link", { name: "Vixi AI", exact: true }).filter({ visible: true }).first().click(); };

if (cold) { await page.reload(); await page.waitForTimeout(1500); }
await nav("1-chat-to-settings", () => clickAcct("Settings"));
await nav("2-settings-to-chat", async () => { const show = page.getByTestId("sidebar-show").filter({ visible: true }); if (await show.count() && (await show.first().getAttribute("aria-expanded")) === "false") { await show.first().click(); await page.waitForTimeout(400); } await home(); });
await nav("3-chat-to-settings-warm", () => clickAcct("Settings"));
await nav("4-settings-to-chat-warm", async () => { const show = page.getByTestId("sidebar-show").filter({ visible: true }); if (await show.count() && (await show.first().getAttribute("aria-expanded")) === "false") { await show.first().click(); await page.waitForTimeout(400); } await home(); });
writeFileSync(`${out}/summary.json`, JSON.stringify(results, null, 1));
await browser.close();
