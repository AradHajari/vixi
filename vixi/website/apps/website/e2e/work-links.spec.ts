// Vixi AI for Work plans on /pricing and the links to /enterprise in the header and footer (the page itself: enterprise.spec.ts). Desktop and mobile screenshots go to evidence/ENT-E4.1/.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, isMobile, shot, test } from "./fixtures";


async function noOverflow(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, "no horizontal scroll").toBeLessThanOrEqual(0);
}

test.describe("Vixi AI for Work", () => {
  test("pricing has the teams plans; consumer plan unchanged", async ({ page }, info) => {
    await page.goto("/pricing");
    // consumer plans (Free, Plus, Pro) stay as they are, in #personal
    for (const id of ["free", "plus", "pro"]) await expect(page.locator("#personal").getByTestId(`plan-${id}`)).toBeVisible();
    // The section is #work; #teams is kept only as an (aria-hidden) anchor for old links.
    const teams = page.locator("#work");
    await expect(teams.getByRole("heading", { level: 2, name: "Vixi AI for Work." })).toBeVisible();
    for (const [plan, price, monthly, model, credits] of [
      ["Team", "$17", "$20", "Fast and best-quality modes included", "$8 in pooled AI credits per paid seat"],
      ["Business", "$42", "$50", "Fast and best-quality modes included", "$25 in pooled AI credits per paid seat"],
    ]) {
      const card = teams.getByRole("region", { name: plan });
      await expect(card).toContainText(price);
      await expect(card).toContainText(`${monthly} month to month`);
      await expect(card).toContainText(model);
      await expect(card).toContainText(credits);
    }
    await expect(teams).toContainText("Yearly billing gives you two months free.");
    await expect(teams.getByRole("region", { name: "Enterprise" })).toContainText("Custom");
    await expect(teams).toContainText("Viewer seats are free");
    await noOverflow(page);
    // Reduced motion so every Reveal in the (taller than the viewport) section is in its final state for the shot.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await page.locator("#work").scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await page.locator("#work").screenshot({ path: shotPath("pricing-teams", info.project.name) });
  });

  test("header and footer link to Vixi AI for Work", async ({ page }, info) => {
    await page.goto("/");
    await expect(page.locator("footer").getByRole("link", { name: "Vixi AI for Work" })).toHaveAttribute("href", "/enterprise");
    await expect(page.locator("footer").getByText("Teams (coming soon)")).toHaveCount(0);
    if (isMobile(info)) {
      await page.getByRole("button", { name: "Open menu" }).click();
      const mobile = page.getByRole("navigation", { name: "Mobile" });
      await mobile.getByRole("button", { name: "Features" }).click();
      await mobile.getByRole("link", { name: /^For teams/ }).click();
    } else {
      const nav = page.getByRole("navigation", { name: "Main" });
      await nav.getByRole("button", { name: "Features" }).hover();
      await page.locator("#mm-p-features").getByRole("link", { name: /^For teams/ }).click();
    }
    await expect(page).toHaveURL(/\/enterprise$/);
  });

  test("axe: no serious or critical issues on /enterprise and /pricing (light and dark)", async ({ browser }, info) => {
    test.skip(isMobile(info), "one axe run is enough");
    for (const theme of ["light", "dark"] as const) {
      const ctx = await browser.newContext({ reducedMotion: "reduce", baseURL: info.project.use.baseURL, viewport: { width: 1360, height: 860 } });
      await ctx.addInitScript((th) => { try { localStorage.setItem("hermes:theme", th); } catch { /* blocked */ } }, theme);
      const page = await ctx.newPage();
      for (const path of ["/enterprise", "/pricing"]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${theme} ${path} ${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`);
        expect(bad).toEqual([]);
      }
      if (theme === "dark") await shot(page, "ENT-E4.1", "pricing-dark", info);
      await ctx.close();
    }
  });
});

function evidencePath(task: string, name: string, project: string) {
  return new URL(`../../../evidence/${task}/${name}-${project}.png`, import.meta.url).pathname;
}
function shotPath(name: string, project: string) {
  return new URL(`../../../evidence/ENT-E4.1/${name}-${project}.png`, import.meta.url).pathname;
}
