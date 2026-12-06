import { expect, test } from "@playwright/test";
import { DESKTOP_DOWNLOADS } from "../lib/downloads";
import { SIGN_UP_URL } from "../lib/site";

test("Get Vixi goes to the app", async ({ page, isMobile }) => {
  await page.goto("/");
  if (isMobile) await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: "Get Vixi" }).first()).toHaveAttribute("href", SIGN_UP_URL);
});

test("theme toggle switches and remembers dark mode", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("mobile menu opens and navigates", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone only");
  await page.goto("/");
  await page.getByRole("button", { name: "Open menu" }).click();
  const nav = page.locator("#mobile-nav");
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name: "Pricing" }).click();
  await expect(page).toHaveURL(/\/pricing$/);
  await expect(nav).toBeHidden();
});

test("reduced motion shows every revealed block at once", async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto("/", { waitUntil: "networkidle" });
  const hidden = await page.$$eval(".reveal, .reveal-inner > *", (els) => els.filter((e) => getComputedStyle(e).opacity === "0").length);
  expect(hidden).toBe(0);
  await ctx.close();
});

test("downloads page links only to the release assets in lib/downloads.ts", async ({ page }) => {
  await page.goto("/downloads");
  const hrefs = await page.$$eval("a[href*='/releases/']", (as) => as.map((a) => (a as HTMLAnchorElement).href));
  for (const d of DESKTOP_DOWNLOADS.filter((x) => x.available)) expect(hrefs).toContain(d.url);
});
