// Live proof of the cloud computer option on a DEV_SLOT=6 stack, NO computer paired. node ui-check/add-cloud-live.mjs <step>; env LIVE_THEME, LIVE_PHONE
import { chromium } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
const env = Object.fromEntries(readFileSync(new URL("../../../.dev/env.6", import.meta.url), "utf8").split("\n").map((l) => l.match(/^(?:export )?([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^['"]|['"]$/g, "")]));
const BASE = "http://s6.localhost:24000";
const OUT = process.env.HOME + "/dev/vixi-root/qa-archive/software-factory/round5/cloud";
mkdirSync(OUT, { recursive: true });
const phone = process.env.LIVE_PHONE === "1", dark = process.env.LIVE_THEME === "dark";
const tag = `${phone ? "phone" : "desktop"}-${dark ? "dark" : "light"}`;
const browser = await chromium.launch();
const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: dark ? "dark" : "light" } : { viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2, colorScheme: dark ? "dark" : "light" });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("PAGEERR", e.message));
page.on("response", async (r) => { if (r.status() >= 400 && (r.url().includes("/v1/") || r.url().includes("/u/"))) console.log("HTTP", r.status(), r.request().method(), r.url().replace(/^https?:\/\/[^/]+/, ""), (await r.text().catch(() => "")).slice(0, 160)); });
await page.goto(BASE + "/signin");
await page.getByLabel("Email").fill(env.DEV_USER_EMAIL); await page.getByLabel("Password").fill(env.DEV_USER_PASSWORD);
await page.getByRole("button", { name: /sign in|log in/i }).first().click();
await page.waitForURL(/\/app/, { timeout: 60000 });
await page.getByRole("button", { name: "Skip" }).click({ timeout: 5000 }).catch(() => {});
const shot = async (n) => { await page.waitForTimeout(500); await page.screenshot({ path: `${OUT}/${n}-${tag}.png` }); console.log("shot", n); };
const T = (id) => page.getByTestId(id);
const step = process.argv[2];
try {
  if (step === "wake") { await page.goto(BASE + "/app"); await page.waitForTimeout(60000); }
  if (step === "dialog") { await page.goto(BASE + "/app/code"); await page.waitForTimeout(3500); await page.keyboard.press("Meta+o"); await T("add-project").waitFor(); await page.waitForTimeout(500); await T("add-input").fill("https://github.com/demo/web-shop"); await page.waitForTimeout(400); await shot("12-dialog-paste"); }
  if (step === "project") {
    await page.goto(BASE + "/app/code?project=5bd44ab8-6c96-4eca-bcc6-8b62a52ce164"); await page.waitForTimeout(5000); await shot("06-project-home-cloud");
    await page.getByRole("tab", { name: /^Git$/ }).click().catch(() => {}); await page.waitForTimeout(1500); await shot("07-git-panel");
  }
  if (step === "git") {
    await page.goto(BASE + "/app/code?project=5bd44ab8-6c96-4eca-bcc6-8b62a52ce164"); await page.waitForTimeout(5000); await shot("08-git-changes");
    const rows = page.locator("[data-testid^=gp-file], .gp-file, .gp-row");
    console.log("rows", await rows.count());
    await page.getByRole("button", { name: /stage all|^Stage$/i }).first().click().catch((e) => console.log("nostage", String(e).slice(0, 80))); await page.waitForTimeout(1500); await shot("09-staged");
    await page.getByPlaceholder(/message|commit/i).first().fill("Edit app.py in the cloud workspace"); await page.getByRole("button", { name: /^Commit/ }).first().click(); await page.waitForTimeout(2500); await shot("10-committed");
    await page.getByRole("button", { name: /push/i }).first().click().catch((e) => console.log("nopush", String(e).slice(0, 80))); await page.waitForTimeout(3000); await shot("11-pushed");
  }
  if (step === "clone") {
    await page.goto(BASE + "/app/code"); await page.waitForTimeout(3000);
    await shot("01-code-home");
    await page.keyboard.press("Meta+o"); await T("add-project").waitFor({ timeout: 8000 }); await page.waitForTimeout(500);
    await shot("02-add-dialog");
    await T("add-input").fill("https://github.com/demo/web-shop"); await page.waitForTimeout(400); await shot("03-pasted");
    await page.keyboard.press("Enter"); await T("add-clone").waitFor({ timeout: 8000 }); await page.waitForTimeout(400); await shot("04-clone-step");
    console.log("dest", await T("add-dest").innerText());
    await T("add-clone-go").click(); await page.waitForURL(/project=/, { timeout: 90000 }); await page.waitForTimeout(2500); await shot("05-project-home");
    console.log("URL", page.url());
  }
} catch (e) { console.log("FAIL", String(e).split("\n").slice(0, 4).join(" | ")); await shot("zz-fail-" + step); }
await browser.close();
