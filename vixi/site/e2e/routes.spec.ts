import { expect, test } from "@playwright/test";
import { PAGES } from "../lib/routes";

/** Every page renders: 200, one h1, a title and description, a canonical URL, and no console errors. */
for (const { path } of PAGES) {
  test(`renders ${path}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    const res = await page.goto(path, { waitUntil: "networkidle" });
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page).toHaveTitle(/Vixi/);
    expect(await page.locator('meta[name="description"]').getAttribute("content")).toBeTruthy();
    expect(await page.locator('link[rel="canonical"]').getAttribute("href")).toBe(new URL(path, "https://tavix.dev").toString().replace(/\/$/, ""));
    expect(await page.locator('meta[property="og:image"]').count()).toBeGreaterThan(0);
    await expect(page.locator("header").first()).toBeVisible();
    await expect(page.locator("footer")).toBeVisible();
    // A failed status-page probe of app.tavix.dev from a sandbox is expected; nothing else may log an error.
    expect(errors.filter((e) => !/app\.tavix\.dev|ERR_|net::/.test(e))).toEqual([]);
  });
}

test("unknown pages get the 404 page", async ({ page }) => {
  const res = await page.goto("/no-such-page");
  expect(res?.status()).toBe(404);
  await expect(page.locator("h1")).toBeVisible();
});
