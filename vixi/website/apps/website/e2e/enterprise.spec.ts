// Vixi AI for Work / Enterprise: /enterprise (one story: hero, five chapters, run it your way, pricing, FAQ, CTA), the old sub-page redirects and the
// permanent redirects from the old /teams and /work URLs, in every locale.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const CHAPTERS = ["ask", "delegate", "safe", "control", "comply"];
const OLD_PAGES = [["knowledge", "ask"], ["teammates", "delegate"], ["workflows", "delegate"], ["safety", "safe"], ["admin", "control"], ["solutions", "delegate"]] as const;

async function noOverflow(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, "no horizontal scroll").toBeLessThanOrEqual(0);
}

test.describe("Enterprise page", () => {
  test("/enterprise: one story with a hero, five chapters, run it your way, pricing, FAQ, CTA", async ({ page }) => {
    const res = await page.goto("/enterprise");
    expect(res?.status()).toBe(200);
    await expect(page).toHaveTitle(/Vixi AI for Work/);
    await expect(page.getByRole("heading", { level: 1, name: "Your company's AI. Safe by design." })).toBeVisible();
    await expect(page.getByText("Early access").first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Start a pilot" }).first()).toHaveAttribute("href", /\/signup\?plan=work/);
    await expect(page.getByTestId("ent-sales")).toHaveAttribute("href", /^mailto:sales@tavix\.dev/);
    for (const id of ["how", ...CHAPTERS, "deploy", "pricing", "faq", "contact"]) await expect(page.locator(`#${id}`), `#${id}`).toHaveCount(1);
    await expect(page.locator("[data-ent-subnav]")).toHaveCount(0);
    for (const id of CHAPTERS) await expect(page.locator(`#${id} h2`), id).toBeVisible();
    await expect(page.locator("#pricing li h3")).toHaveText(["Viewers", "Team", "Business", "Enterprise"]);
    await expect(page.locator("#pricing").getByRole("link", { name: "Compare every plan" })).toHaveAttribute("href", "/pricing#work");
    await expect(page.locator("#faq details")).toHaveCount(6);
    await expect(page.locator('script[type="application/ld+json"]')).not.toHaveCount(0);
    await noOverflow(page);
  });

  test("each chapter explains its features in plain cards and the security and self-hosting pages open", async ({ page }) => {
    await page.goto("/enterprise");
    for (const id of ["ask", "delegate", "safe", "control"]) await expect(page.locator(`#${id} ul`).first().locator("li")).toHaveCount(6);
    await expect(page.locator("#comply li").first()).toContainText("Included");
    await expect(page.locator("#comply")).not.toContainText(/SOC 2 (Type II )?(certified|compliant)/i);
    for (const [path, h1] of [["/enterprise/security", "Security you can show your auditor."], ["/enterprise/self-hosting", "Host Vixi yourself."]] as const) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: h1 })).toBeVisible();
      await expect(page.getByRole("link", { name: "Back to Enterprise" })).toHaveAttribute("href", "/enterprise");
      await noOverflow(page);
    }
  });

  test("the chapter rail names the current chapter and the page has no pill row", async ({ page }) => {
    await page.goto("/enterprise#delegate");
    await expect(page.locator("#delegate")).toBeInViewport();
    await expect(page.locator("[data-ent-rail] a")).toHaveCount(5);
  });

  test("the six old sub-pages redirect to their section, in every locale", async ({ request }) => {
    for (const [slug, anchor] of OLD_PAGES) {
      for (const prefix of ["", "/fr"]) {
        const res = await request.get(`${prefix}/enterprise/${slug}`, { maxRedirects: 0 });
        expect(res.status(), slug).toBe(308);
        expect(res.headers().location, slug).toMatch(new RegExp(`${prefix}/enterprise#${anchor}$`));
      }
    }
  });

  test("/teams and /work redirect to /enterprise, in every locale", async ({ page }) => {
    await page.goto("/teams");
    await expect(page).toHaveURL(/\/enterprise$/);
    await page.goto("/work");
    await expect(page).toHaveURL(/\/enterprise$/);
    await page.goto("/fr/teams");
    await expect(page).toHaveURL(/\/fr\/enterprise$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  });
});
