import { expect, test } from "@playwright/test";

test("the compact steps line opens and closes the step list", async ({ page }) => {
  await page.goto("/");
  const toggle = page.locator("[data-steps-toggle], [data-reel-strip]").first();
  await toggle.waitFor({ timeout: 40_000 });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});
