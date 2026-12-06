// B4: plans and billing on the web (mock backend, fake processor; docs/BILLING.md). Pricing → sign-up with a plan →
// card → 1-month free trial → Plan & billing (status, card, invoices, activity, upgrade, scheduled downgrade,
// cancel/resume) → trial-ending banner → day 31 → active; gated features show upgrade prompts. Desktop + mobile.
import type { Page, TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, apiAs, expect, gotoTab, mockPost, readyComposer, settingsSection, shot, test, uniqueEmail } from "./fixtures";

test.skip(!MOCK, "billing E2E runs against the mock (live billing: services/control/test/stripe-billing-live.test.ts)");

async function signUpWithPlan(page: Page, info: TestInfo, plan: "plus" | "pro", interval: "month" | "year") {
  const email = uniqueEmail(`plan-${plan}`, info);
  await page.goto(`/signup?plan=${plan}&interval=${interval}`);
  await expect(page.getByTestId(`signup-plan-${plan}`)).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("signup-plan-summary")).toContainText("1‑month free trial");
  await page.getByLabel("Name").fill("Trial User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-42");
  return email;
}

test.describe("plans & billing", () => {
  // The public /pricing page is now the localized brand-site page ("Free in beta" + For teams); the Free/Plus/Pro
  // cards are not on it yet (Arad to decide, see TASKS.md E6.1). Sign-up with ?plan= and Plan & billing still work.
  test.fixme("pricing: three plans, monthly/yearly, trial CTAs, no model names or limits", async ({ page }, info) => {
    await page.goto("/pricing");
    for (const p of ["free", "plus", "pro"]) await expect(page.getByTestId(`plan-${p}`)).toBeVisible();
    await expect(page.getByTestId("intelligence-free")).toHaveText(/Everyday intelligence/);
    await expect(page.getByTestId("intelligence-plus")).toHaveText(/Smarter intelligence/);
    await expect(page.getByTestId("intelligence-pro")).toHaveText(/Most capable intelligence/);
    await expect(page.getByTestId("price-plus")).toHaveText("CA$14.99");
    await expect(page.getByTestId("price-pro")).toHaveText("CA$29.99");
    await expect(page.getByTestId("cta-plus")).toHaveText("Start 1‑month free trial");
    await expect(page.getByTestId("cta-free")).toHaveText("Get started");
    await shot(page, "B4", "pricing-monthly", info, { fullPage: true });
    await page.getByTestId("interval-year").click();
    await expect(page.getByTestId("price-plus")).toHaveText("CA$149.90");
    await expect(page.getByTestId("price-pro")).toHaveText("CA$299.90");
    await expect(page.getByTestId("cta-pro")).toHaveAttribute("href", "/signup?plan=pro&interval=year");
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(/claude-|haiku|sonnet|opus|token|budget|usage limit|free in beta|placeholder/i);
    await shot(page, "B4", "pricing-yearly", info, { fullPage: true });
    await page.getByTestId("cta-plus").click();
    await expect(page).toHaveURL(/\/signup\?plan=plus&interval=year/);
  });

  test("sign up with a plan → card → free trial → billing page; upgrade, downgrade, cancel/resume; renewal", async ({ page }, info) => {
    test.setTimeout(150_000);
    const email = await signUpWithPlan(page, info, "plus", "month");
    await shot(page, "B4", "signup-trial", info);
    await page.getByRole("button", { name: "Continue to free trial" }).click();
    await expect(page).toHaveURL(/\/app\/billing/, { timeout: 30_000 });
    const checkout = page.getByTestId("checkout");
    await expect(checkout).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("dialog")).toContainText("Start your free month of Vixi AI Plus");
    await expect(page.getByTestId("checkout-terms")).toContainText("Cancel anytime before");
    await expect(page.getByTestId("start-trial")).toBeDisabled(); // card required
    await page.getByTestId("test-card-visa").click();
    await expect(page.getByTestId("pick-card-4242")).toHaveAttribute("aria-checked", "true");
    await shot(page, "B4", "checkout", info);
    await page.getByTestId("start-trial").click();
    await expect(page.getByText("Your free trial of Vixi AI Plus has started")).toBeVisible();
    await expect(page.getByTestId("plan-name")).toHaveText("Vixi AI Plus");
    await expect(page.getByTestId("billing-status")).toHaveText("Free trial · 30 days left");
    await expect(page.getByTestId("trial-line")).toContainText("then CA$14.99/month");
    await expect(page.getByTestId("billing-card")).toContainText("Visa ••4242");
    await expect(page.getByTestId("invoice-row")).toHaveCount(1);
    await expect(page.getByTestId("activity")).toContainText("Requests");
    await expect(page.locator("main")).not.toContainText(/claude|haiku|sonnet|opus|\bcost\b/i);
    await shot(page, "B4", "billing-trial", info, { fullPage: true });

    // Upgrade (immediate; trial continues).
    await page.getByTestId("choose-pro").click();
    await expect(page.getByRole("dialog")).toContainText("free trial continues");
    await page.getByTestId("confirm-change").click();
    await expect(page.getByTestId("plan-name")).toHaveText("Vixi AI Pro");
    // Downgrade at period end, then keep the current plan.
    await page.getByTestId("choose-plus").click();
    await page.getByTestId("confirm-change").click();
    await expect(page.getByTestId("scheduled-line")).toContainText("Switching to Vixi AI Plus (monthly)");
    await page.getByTestId("choose-pro").click(); // "Keep this plan"
    await expect(page.getByTestId("scheduled-line")).toHaveCount(0);
    // Cancel at period end, then resume.
    await page.getByTestId("cancel-plan").click();
    // The cancel sheet itself: the plan-change sheet closed a moment ago can still be on its way out on a phone.
    await expect(page.getByRole("dialog").filter({ has: page.getByTestId("confirm-cancel") })).toContainText("You won’t be charged");
    await page.getByTestId("confirm-cancel").click();
    await expect(page.getByTestId("ends-line")).toBeVisible();
    await shot(page, "B4", "billing-canceling", info, { fullPage: true });
    await page.getByTestId("resume-plan").click();
    await expect(page.getByTestId("ends-line")).toHaveCount(0);

    // Settings shows the plan; Pro features are unlocked.
    await page.goto("/app/settings#account");
    await expect(page.getByTestId("settings-plan")).toContainText("Pro · Free trial", { timeout: BOOT_TIMEOUT });
    await expect(page.getByTestId("upgrade-keepAwake")).toHaveCount(0);

    // 3 days before the first charge: banner across the app.
    await mockPost("/__mock/billing/advance", { email, days: 28 });
    await page.goto("/app");
    await expect(page.getByTestId("trial-ending")).toContainText(/ends in 2 days — your card will be charged CA\$29\.99/, { timeout: BOOT_TIMEOUT });
    await shot(page, "B4", "trial-ending-banner", info);
    // Day 31: converts and the first invoice is paid.
    await mockPost("/__mock/billing/advance", { email, days: 3 });
    await page.goto("/app/billing");
    await expect(page.getByTestId("billing-status")).toHaveText("Active");
    await expect(page.getByTestId("invoice-row").first()).toContainText("CA$29.99");
    await expect(page.getByTestId("invoice-row").first()).toContainText("Paid");
    await expect(page.getByTestId("invoice-pdf").first()).toHaveAttribute("href", /\/__mock\/invoice\/.+pdf=1/);
    await shot(page, "B4", "billing-active", info, { fullPage: true });
    await page.locator("#activity").scrollIntoViewIfNeeded();
    await shot(page, "B4", "billing-activity-invoices", info);
  });

  test("Free account: gated features show upgrade prompts; no-trial card asks first; 3-D Secure trial", async ({ page }, info) => {
    test.setTimeout(120_000);
    const email = uniqueEmail("plan-free", info);
    await page.goto("/signup");
    await expect(page.getByTestId("signup-plan-free")).toHaveAttribute("aria-checked", "true");
    await page.getByLabel("Name").fill("Free User");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct-horse-42");
    await page.getByRole("button", { name: "Create my Vixi" }).click();
    await readyComposer(page);   // a new account lands on the first-run welcome, which hides the composer until it is passed
    await gotoTab(page, "Settings");
    await settingsSection(page, "account");
    await expect(page.getByTestId("settings-plan")).toHaveText("Vixi AI Free");
    await expect(page.getByTestId("upgrade-keepAwake")).toContainText("Pro");
    await shot(page, "B4", "settings-upgrade-prompts", info, { fullPage: true });
    // The best-of-two prompt sits with the coding rows, which are in the Connections section of Settings now.
    await settingsSection(page, "connections");
    await expect(page.getByTestId("upgrade-bestOfTwo")).toContainText("Pro");
    await shot(page, "B4", "settings-upgrade-prompt-coding", info, { fullPage: true });
    await settingsSection(page, "account");
    // Server-side gate too (not just the UI).
    const gated = await apiAs<{ error: { code: string; message: string } }>(page, "PATCH", "/v1/settings", { bestOfTwo: true });
    expect(gated.status).toBe(403);
    expect(gated.body.error.code).toBe("upgrade_required");

    await page.getByTestId("upgrade-keepAwake").getByRole("link").click();
    await expect(page.getByTestId("checkout")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("test-card-visa_3ds").click();
    await page.getByTestId("start-trial").click();
    await expect(page.getByTestId("bank-dialog")).toContainText("allow future charges");
    await page.getByTestId("bank-complete").click();
    await expect(page.getByTestId("plan-name")).toHaveText("Vixi AI Pro");
    await expect(page.getByTestId("billing-status")).toHaveText(/Free trial/);
    // Plan ends → Free again; a second trial isn't offered.
    await page.getByTestId("cancel-plan").click();
    await page.getByTestId("confirm-cancel").click();
    await mockPost("/__mock/billing/advance", { email, days: 31 });
    await page.reload();
    await expect(page.getByTestId("billing-status")).toHaveText("Ended", { timeout: BOOT_TIMEOUT });
    await expect(page.getByTestId("choose-plus")).toHaveText("Subscribe to Plus");
    await page.getByTestId("choose-plus").click();
    await page.getByTestId("pick-card-3184").click();
    // No trial left: the checkout itself says so before any click (no separate confirm dialog).
    const checkout = page.getByRole("dialog", { name: "Subscribe to Vixi AI Plus" });
    await expect(checkout).toBeVisible();
    await expect(page.getByTestId("checkout-due-today")).toHaveText("CA$14.99");
    // The account's one trial is used, so no card gets one: the summary charges today and its terms are the renewal terms,
    // never the free month. The per-card note ("This card was already used for a free trial ... Use a different card to get
    // the free month", 63bc55a66) is only for an account that still has its trial, so here it must NOT show (it would
    // promise a free month that no card can get).
    await expect(page.getByTestId("checkout-terms")).toHaveText(/^Renews every month until you cancel\./);
    await expect(page.getByTestId("checkout-terms")).not.toContainText("Free for 1 month");
    await expect(page.getByTestId("checkout-card-no-trial")).toHaveCount(0);
    await expect(page.getByTestId("start-trial")).toHaveText("Pay CA$14.99 and subscribe");
    await page.getByTestId("start-trial").click();
    await expect(page.getByRole("dialog", { name: "No free trial for this card" })).toHaveCount(0);
    await expect(page.getByTestId("bank-dialog")).toContainText("confirm today’s payment");
    await page.getByTestId("bank-complete").click();
    await expect(page.getByTestId("billing-status")).toHaveText("Active");
  });
});
