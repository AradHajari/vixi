// What Vixi knows -> a learned skill with saved code (an agent-made tool, F9; docs/SKILLS-REGISTRY.md section 6):
// review state, what it can reach, review notes, the code on demand, and Delete as the revoke. Mock only (the mock's
// sample tree has one approved and one pending tool). Screenshots: evidence/F9/ (light + dark, desktop + phone).
import type { Page, TestInfo } from "@playwright/test";
import { expect, MOCK, shot, signUp, sleepInstance, test } from "./fixtures";

/** Screenshot the settled frame: finish every finite animation (page cross-fade, chevron turn) first. */
async function settledShot(page: Page, name: string, info: TestInfo) {
  await page.waitForTimeout(150);
  await page.evaluate(() => { for (const a of document.getAnimations()) if (Number.isFinite(a.effect?.getComputedTiming().endTime ?? Infinity)) a.finish(); });
  await page.waitForTimeout(350);
  await shot(page, "F9", name, info, { fullPage: true });
}

for (const theme of ["light", "dark"] as const) {
  test(`saved code of a learned skill (${theme})`, async ({ page }, info) => {
    test.skip(!MOCK, "mock sample skills");
    await page.addInitScript((th) => { try { localStorage.setItem("hermes:theme", th); } catch { /* blocked */ } }, theme);
    await signUp(page, info, `f9-${theme}`);
    await page.goto("/app/memory?tab=skills");
    await page.getByText("Eu csv total").first().click();
    const card = page.getByTestId("skill-tool");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("skill-tool-state")).toHaveText("Reviewed");
    await expect(page.getByTestId("skill-tool-permissions")).toContainText("Internet: none");
    await expect(page.getByTestId("skill-tool-permissions")).toContainText("can't run other programs");
    await expect(page.getByTestId("skill-tool-code")).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    await settledShot(page, `tool-approved-${theme}`, info);
    await page.getByTestId("skill-tool-code-toggle").click();
    await expect(page.getByTestId("skill-tool-code")).toContainText("def run(args):");
    await expect(page.getByTestId("skill-tool-code-toggle")).toHaveAttribute("aria-expanded", "true");
    await settledShot(page, `tool-code-${theme}`, info);

    await page.goto("/app/memory?tab=skills");
    await page.getByText("Iban check").first().click();
    await expect(page.getByTestId("skill-tool-state")).toHaveText("Waiting for review");
    await expect(page.getByTestId("skill-tool")).toContainText("won't run until the review approves it");
    await settledShot(page, `tool-pending-${theme}`, info);

    // revoke = delete the skill
    await page.getByTestId("skill-delete").click();
    await page.getByTestId("skill-delete-confirm").click();
    await expect(page.getByText("Iban check")).toHaveCount(0);
    await sleepInstance(page);
  });
}

test("saved code respects reduced motion", async ({ page }, info) => {
  test.skip(!MOCK, "mock sample skills");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signUp(page, info, "f9-rm");
  await page.goto("/app/memory?tab=skills");
  await page.getByText("Eu csv total").first().click();
  await page.getByTestId("skill-tool-code-toggle").click();
  const dur = await page.locator(".kn-toolcard-chev").evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(parseFloat(dur)).toBeLessThan(0.01);   // the app-wide reduced-motion switch (globals.css)
  await sleepInstance(page);
});
