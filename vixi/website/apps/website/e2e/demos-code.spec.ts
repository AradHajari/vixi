import { expect, test } from "./fixtures";

// The coding demo (code.a): engine switch, Compare + pick → PR, and the merge-on-approval ending.
const demo = (page: import("@playwright/test").Page) => page.locator('[data-demo="code"]:visible').first();

test("the coding page is a gallery of every coding scenario", async ({ page }) => {
  await page.goto("/use-cases/coding");
  const tabs = page.locator("#demo [role=tablist] [role=tab]");
  await expect(tabs).toHaveCount(6);
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await expect(tabs.first()).toHaveAttribute("data-scenario-tab", "code.a");
  await tabs.nth(3).click();
  await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('#demo [data-demo="github"]:visible')).toBeVisible();
});

test.describe("code demo", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/use-cases/coding");
    await demo(page).scrollIntoViewIfNeeded();
  });

  test("the Claude Code / Codex switch changes the engine", async ({ page }, info) => {
    const d = demo(page);
    await expect(d).toHaveAttribute("data-mode", "claude");
    await d.getByRole("radio", { name: "Codex" }).click();
    await expect(d).toHaveAttribute("data-mode", "codex");
    await expect(d.getByRole("radio", { name: "Codex" })).toHaveAttribute("aria-checked", "true");
    if (info.project.name === "desktop") await expect(d.locator('[data-engine="codex"]').first()).toBeVisible({ timeout: 25_000 });
    else await expect(d.getByText("Prompt for your Codex").first()).toBeVisible({ timeout: 25_000 });
    await d.getByRole("radio", { name: "Claude Code" }).click();
    await expect(d).toHaveAttribute("data-mode", "claude");
    if (info.project.name === "desktop") await expect(d.locator('[data-engine="claude"]').first()).toBeVisible({ timeout: 25_000 });
    else await expect(d.getByText("Prompt for your Claude Code").first()).toBeVisible({ timeout: 25_000 });
  });

  test("Compare shows both results and the pick opens the PR", async ({ page }, info) => {
    const d = demo(page);
    await d.getByRole("radio", { name: "Compare" }).click();
    await expect(d).toHaveAttribute("data-mode", "compare");
    // Wide: the pick on the side-by-side cards. Phone: the pick card in the thread.
    const where = info.project.name === "desktop" ? d.locator("[data-compare]") : d.locator("[data-pick]");
    const pick = where.getByRole("button", { name: "Open the PR with Codex’s fix" });
    await expect(pick).toBeEnabled({ timeout: 35_000 });
    await pick.click();
    await expect(d.locator('[data-pick="codex"]')).toBeVisible();
    await expect(d.getByText("PR #214 opened with Codex’s fix")).toBeVisible({ timeout: 25_000 });
  });

  test("after the PR, Vixi merges once you approve", async ({ page }) => {
    test.setTimeout(100_000); // the film plays at 1/1.4 speed (PACE in components/demos/timeline.ts)
    const d = demo(page);
    await expect(d.getByText("Merge when checks pass?")).toBeVisible({ timeout: 65_000 });
    await expect(d.locator("[data-merged]")).toBeVisible({ timeout: 25_000 });
    await expect(d.locator("[data-merged]")).toHaveText("Merged into main");
  });
});

test("devices demo: phone and Mac stage, no orb", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the stage shows in the window variant");
  await page.goto("/use-cases/devices");
  const d = page.locator('[data-demo="devices"]:visible').first();
  await d.scrollIntoViewIfNeeded();
  await expect(d.locator('[data-stage="devices"]')).toBeVisible();
  await expect(d.getByText("Your phone, away", { exact: true })).toBeVisible();
  await expect(d.getByText("Your Mac, at home", { exact: true })).toBeVisible();
});
