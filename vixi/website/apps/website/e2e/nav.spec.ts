import { expect, isMobile, test } from "./fixtures";

const AUDIENCES = ["developers", "professionals", "founders", "families", "students", "teachers", "schools"];

test.describe("header mega-menu", () => {
  test("hover opens a panel, moving across switches it, Esc closes it", async ({ page }, info) => {
    test.skip(isMobile(info), "desktop menu");
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    const features = nav.getByRole("button", { name: "Features" });
    await features.hover();
    await expect(features).toHaveAttribute("aria-expanded", "true");
    const panel = page.locator("#mm-p-features");
    await expect(panel.getByRole("link", { name: /Developers/ })).toBeVisible();

    await nav.getByRole("button", { name: "Use cases" }).hover();
    await expect(nav.getByRole("button", { name: "Use cases" })).toHaveAttribute("aria-expanded", "true");
    await expect(features).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#mm-p-use-cases").getByRole("link", { name: "Travel" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(nav.getByRole("button", { name: "Use cases" })).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#mm-p-use-cases").getByRole("link", { name: "Travel" })).toBeHidden();
    await expect(nav.getByRole("button", { name: "Use cases" })).toBeFocused();
  });

  test("keyboard: Enter opens and focuses the panel, Tab walks it, a link navigates", async ({ page, browserName }, info) => {
    test.skip(isMobile(info), "desktop menu");
    test.skip(browserName === "webkit", "WebKit's Tab skips links unless the 'Press Tab to highlight each item' setting is on");
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    const features = nav.getByRole("button", { name: "Features" });
    await features.focus();
    await page.keyboard.press("Enter");
    await expect(features).toHaveAttribute("aria-expanded", "true");
    const panel = page.locator("#mm-p-features");
    await expect(panel.getByRole("link", { name: /^Developers/ })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(panel.getByRole("link", { name: /^Professionals/ })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(features).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(panel.getByRole("link", { name: /^Developers/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/for\/developers$/);
    await expect(features).toHaveAttribute("aria-expanded", "false");
  });

  test("Pricing stays a plain link and closes an open panel", async ({ page }, info) => {
    test.skip(isMobile(info), "desktop menu");
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await nav.getByRole("button", { name: "Security" }).hover();
    await expect(nav.getByRole("button", { name: "Security" })).toHaveAttribute("aria-expanded", "true");
    await nav.getByRole("link", { name: "Pricing" }).hover();
    await expect(nav.getByRole("button", { name: "Security" })).toHaveAttribute("aria-expanded", "false");
  });

  test("mobile: an accordion opens and its link navigates", async ({ page }, info) => {
    test.skip(!isMobile(info), "mobile menu");
    await page.goto("/");
    await page.getByRole("button", { name: "Open menu" }).click();
    const mobile = page.getByRole("navigation", { name: "Mobile" });
    const uc = mobile.getByRole("button", { name: "Use cases" });
    await uc.click();
    await expect(uc).toHaveAttribute("aria-expanded", "true");
    await mobile.getByRole("link", { name: "Travel" }).click();
    await expect(page).toHaveURL(/\/use-cases\/travel$/);
    await expect(page.getByRole("button", { name: "Open menu" })).toBeVisible();
  });
});

test.describe("audience pages", () => {
  for (const slug of AUDIENCES) {
    test(`/for/${slug} has a hero, features, a live demo and a CTA`, async ({ page }, info) => {
      test.skip(isMobile(info) && slug !== "families", "one audience page on mobile");
      // Schools are sales-provisioned: /for/schools is a contact page without a demo or sign-up (edu.spec.ts).
      test.skip(slug === "schools", "a contact page, covered by edu.spec.ts");
      const res = await page.goto(`/for/${slug}`);
      expect(res?.status()).toBe(200);
      await expect(page.locator("h1")).toHaveCount(1);
      expect(await page.locator("#features li").count()).toBeGreaterThanOrEqual(4);
      // The "see how it works" slot: a live demo, or the recorded run of the real app (education pages).
      await expect(page.locator("#demo [data-demo]:visible, #demo video").first()).toBeVisible();
      await expect(page.locator("#faq details")).not.toHaveCount(0);
      await expect(page.getByRole("link", { name: "Get Vixi" }).first()).toBeVisible();
      const og = await page.locator('meta[property="og:image"]').getAttribute("content");
      expect(og).toContain(`/for/${slug}/opengraph-image`);
    });
  }

  test("the footer links every audience page", async ({ page }) => {
    await page.goto("/");
    const footer = page.locator("footer");
    for (const slug of AUDIENCES) await expect(footer.locator(`a[href="/for/${slug}"]`)).toHaveCount(1);
  });

  test("Enterprise is a dropdown after Use cases, with the same kind of panel", async ({ page }, info) => {
    test.skip(isMobile(info), "desktop menu");
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.locator("[data-mm-top]")).toHaveText(["Features", "Use cases", "Enterprise", "Integrations", "Security", "Docs", "Pricing", "Download"]);   // Docs joined the bar with the public docs
    await nav.getByRole("button", { name: "Enterprise" }).hover();
    const panel = page.locator("#mm-p-enterprise");
    for (const [name, href] of [["Overview", "/enterprise"], ["Ask", "/enterprise#ask"], ["Delegate", "/enterprise#delegate"], ["Stay safe", "/enterprise#safe"], ["Control", "/enterprise#control"], ["Comply", "/enterprise#comply"], ["Security and compliance", "/enterprise/security"], ["Self-hosting", "/enterprise/self-hosting"]] as const) {
      await expect(panel.getByRole("link", { name: new RegExp(`^${name}`) }).first()).toHaveAttribute("href", href);
    }
    await expect(panel.getByRole("link", { name: "Pricing for teams" })).toHaveAttribute("href", "/pricing#work");
    await expect(panel.getByRole("link", { name: "Talk to sales" })).toHaveAttribute("href", "/enterprise#contact");
    await expect(panel.getByRole("link", { name: /^Watch Vixi work at work/ })).toHaveAttribute("href", "/enterprise#ask");
  });
});
