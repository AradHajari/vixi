// Live proof of the coder member chat on a DEV_SLOT stack (real node, fake claude). Usage: node ui-check/factory-live.mjs <step> ; env LIVE_OUT, LIVE_THEME, LIVE_PHONE
import { chromium } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
const env = Object.fromEntries(readFileSync(new URL(`../../../.dev/env.${process.env.DEV_SLOT ?? 1}`, import.meta.url), "utf8").split("\n").map((l) => l.match(/^(?:export )?([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^['"]|['"]$/g, "")]));
export const BASE = `http://s${process.env.DEV_SLOT ?? 1}.localhost:${18000 + 1000 * Number(process.env.DEV_SLOT ?? 1)}`;
export const OUT = process.env.LIVE_OUT ?? "/tmp/claude-501/p";
mkdirSync(OUT, { recursive: true });
export async function open({ phone = false, dark = false } = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: dark ? "dark" : "light" } : { viewport: { width: 1360, height: 860 }, colorScheme: dark ? "dark" : "light" });
  const page = await context.newPage();
  page.errors = []; page.on("pageerror", (e) => page.errors.push(e.message));
  return { browser, context, page };
}
export async function login(page) {
  await page.goto(BASE + "/signin");
  await page.getByLabel("Email").fill(env.DEV_USER_EMAIL); await page.getByLabel("Password").fill(env.DEV_USER_PASSWORD);
  await page.getByRole("button", { name: /sign in|log in/i }).first().click();
  await page.waitForURL(/\/app/, { timeout: 60000 });
  await page.getByRole("button", { name: "Skip" }).click({ timeout: 8000 }).catch(() => {});
}
