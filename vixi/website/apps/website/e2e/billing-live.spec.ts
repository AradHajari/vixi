// B5: plans against a live deployment in Stripe TEST mode (staging, then production; docs/BILLING.md). Real Stripe
// Payment Element (Stripe's published test card, typed only into Stripe's iframe) → card-required 1-month free trial →
// Stripe has a trialing subscription on the right price → webhooks delivered → upgrade (trial kept) → cancel/resume →
// Pro features unlocked → cancel (cleanup). Day-31 conversion and failed renewals are covered with Stripe test clocks
// in services/control/test/stripe-billing-live.test.ts.
//   E2E_BASE_URL=… E2E_API_URL=… E2E_EDGE_URL=… E2E_DEV_KEY=… STRIPE_KEY=sk_test_… npx playwright test e2e/billing-live.spec.ts --project=desktop
import type { FrameLocator, Page } from "@playwright/test";
import { BOOT_TIMEOUT, LIVE, MOCK, apiAs, expect, shot, signUp, sleepInstance, test } from "./fixtures";

const STRIPE_KEY = process.env.STRIPE_KEY ?? "";
// Stripe test cards share one fingerprint per number, and Hermes allows one trial per card, so a number that already had a
// trial on this deployment takes the "no free trial → subscribe today" path (also asserted). E2E_CARD picks another one
// (e.g. 5555555555554444, 2223003122003222, 5200828282828210, 4000056655665556).
const CARD = (process.env.E2E_CARD ?? "4242424242424242").replace(/\s/g, "");
const LAST4 = CARD.slice(-4);

async function stripe<T>(path: string): Promise<T> {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { headers: { authorization: `Bearer ${STRIPE_KEY}` } });
  if (!r.ok) throw new Error(`Stripe ${path}: ${r.status}`);
  return r.json() as Promise<T>;
}

function paymentElement(page: Page): FrameLocator {
  return page.frameLocator('[data-testid="stripe-setup"] iframe[name^="__privateStripeFrame"]').first();
}

type Billing = { plan: string; status: string; interval: string; trialEndsAt: string | null; cancelAtPeriodEnd: boolean };

test.describe("plans live (Stripe test mode)", () => {
  test.skip(!LIVE || MOCK, "live deployment only");
  test.skip(!/^sk_test_/.test(STRIPE_KEY), "needs STRIPE_KEY (test mode) to check Stripe's side");
  // Google Pay inside Stripe's frame logs report-only frame-ancestors warnings; nothing is blocked.
  test.use({ allowConsole: [/Framing 'https:\/\/pay\.google\.com\/' violates the following report-only Content Security Policy/] });
  test.describe.configure({ timeout: 600_000 });

  test("free → card in Stripe's fields → Plus (trial, or no second trial per card) → Stripe subscription + webhooks → Pro → cancel/resume → cancel", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "one live run");
    await signUp(page, info, "plan-live");
    const before = await apiAs<Billing>(page, "GET", "/v1/billing");
    expect(before.body).toMatchObject({ plan: "free", status: "free" });

    await page.goto("/app/billing");
    await expect(page.locator("main")).not.toContainText(/claude|haiku|sonnet|opus|free in beta|demo/i, { timeout: BOOT_TIMEOUT });
    await page.getByTestId("choose-plus").click();
    const checkout = page.getByTestId("checkout");
    await expect(checkout).toBeVisible({ timeout: 30_000 });
    await expect(checkout).toContainText("Free for 1 month");
    await expect(page.getByTestId("start-trial")).toBeDisabled(); // card required

    // No saved card yet: Stripe's Payment Element opens inside the checkout.
    await expect(page.getByTestId("stripe-setup")).toBeVisible({ timeout: 30_000 });
    const f = paymentElement(page);
    await f.locator('input[name="number"]').fill(CARD);
    await f.locator('input[name="expiry"]').fill("12 / 34");
    await f.locator('input[name="cvc"]').fill("123");
    const country = f.locator('select[name="country"]');
    if (await country.count()) await country.selectOption("CA");
    const postal = f.locator('input[name="postalCode"]');
    if (await postal.count()) await postal.fill("H3A 0G4");
    await page.getByRole("button", { name: "Save card" }).click();
    await expect(page.getByTestId(`pick-card-${LAST4}`)).toHaveAttribute("aria-checked", "true", { timeout: 60_000 });
    await expect(page.locator('input[autocomplete^="cc-"], input[name="number"]')).toHaveCount(0); // no card fields in our DOM
    await shot(page, "B5", "live-checkout", info);
    // The checkout knows before any click whether this card still gets a free trial (one per card fingerprint).
    const noTrialNote = page.getByTestId("checkout-card-no-trial");
    await expect(page.getByTestId("checkout-due-today")).toBeVisible({ timeout: 30_000 });
    const trial = !(await noTrialNote.isVisible());
    if (trial) await expect(page.getByTestId("checkout-due-today")).toHaveText("CA$0");
    else await expect(page.getByTestId("checkout-due-today")).toHaveText("CA$14.99");
    await page.getByTestId("start-trial").click();
    await expect(page.getByTestId("plan-name")).toHaveText("Vixi AI Plus", { timeout: 60_000 });
    if (trial) {
      await expect(page.getByTestId("billing-status")).toHaveText(/Free trial · 3[01] days left/);
      await expect(page.getByTestId("trial-line")).toContainText("CA$14.99/month");
      await shot(page, "B5", "live-trial", info, { fullPage: true });
    } else {
      // One trial per card (fingerprint): the checkout said so and charged today.
      await expect(page.getByTestId("billing-status")).toHaveText("Active");
      await expect(page.getByTestId("invoice-row").first()).toContainText("CA$14.99", { timeout: 60_000 });
      await expect(page.getByTestId("invoice-row").first()).toContainText("Paid");
      await shot(page, "B5", "live-subscribed-today", info, { fullPage: true });
    }
    await expect(page.getByTestId("billing-card")).toContainText(LAST4);

    // Stripe's side: one subscription on plus_monthly with the card on file; trialing ~1 month, or active and paid.
    // (customers.list by email is immediate; Stripe's search index lags up to a minute.)
    const me = await apiAs<{ user: { id: string; email: string } }>(page, "GET", "/v1/me");
    const customers = await stripe<{ data: { id: string; metadata: Record<string, string> }[] }>(`customers?email=${encodeURIComponent(me.body.user.email)}`);
    expect(customers.data).toHaveLength(1);
    expect(customers.data[0]!.metadata.user_id).toBe(me.body.user.id);
    const subs = await stripe<{ data: { id: string; status: string; trial_end: number | null; default_payment_method: string | null; latest_invoice: { status: string; amount_paid: number } | null; items: { data: { price: { lookup_key: string; unit_amount: number; currency: string } }[] } }[] }>(
      `subscriptions?customer=${customers.data[0]!.id}&status=all&expand[]=data.items.data.price&expand[]=data.latest_invoice`);
    expect(subs.data).toHaveLength(1);
    const sub = subs.data[0]!;
    expect(sub.items.data[0]!.price).toMatchObject({ lookup_key: "plus_monthly", unit_amount: 1499, currency: "cad" });
    expect(sub.default_payment_method).toMatch(/^pm_/);
    if (trial) {
      expect(sub.status).toBe("trialing");
      const trialDays = (sub.trial_end! * 1000 - Date.now()) / 86_400_000;
      expect(trialDays).toBeGreaterThan(27);
      expect(trialDays).toBeLessThan(32);
    } else {
      expect(sub.status).toBe("active");
      expect(sub.trial_end).toBeNull();
      expect(sub.latest_invoice).toMatchObject({ status: "paid", amount_paid: 1499 });
    }

    // Webhooks reached both endpoints (pending_webhooks drops to 0 once every endpoint answered 2xx).
    await expect.poll(async () => {
      const ev = await stripe<{ data: { type: string; pending_webhooks: number; data: { object: { id: string } } }[] }>("events?type=customer.subscription.created&limit=20");
      return ev.data.find((e) => e.data.object.id === sub.id)?.pending_webhooks;
    }, { timeout: 120_000, intervals: [3000] }).toBe(0);

    // Upgrade now (trial kept), then cancel at period end and resume.
    await page.getByTestId("choose-pro").click();
    if (trial) await expect(page.getByRole("dialog")).toContainText("free trial continues");
    await page.getByTestId("confirm-change").click();
    await expect(page.getByTestId("plan-name")).toHaveText("Vixi AI Pro", { timeout: 60_000 });
    await expect.poll(async () => (await stripe<{ items: { data: { price: { lookup_key: string } }[] } }>(`subscriptions/${sub.id}?expand[]=items.data.price`)).items.data[0]!.price.lookup_key, { timeout: 60_000 }).toBe("pro_monthly");
    await page.getByTestId("cancel-plan").click();
    await page.getByTestId("confirm-cancel").click();
    await expect(page.getByTestId("ends-line")).toBeVisible({ timeout: 60_000 });
    expect((await stripe<{ cancel_at_period_end: boolean }>(`subscriptions/${sub.id}`)).cancel_at_period_end).toBe(true);
    await page.getByTestId("resume-plan").click();
    await expect(page.getByTestId("ends-line")).toHaveCount(0, { timeout: 60_000 });
    expect((await stripe<{ cancel_at_period_end: boolean }>(`subscriptions/${sub.id}`)).cancel_at_period_end).toBe(false);

    // Pro unlocked server-side (not just the UI).
    const pro = await apiAs<{ bestOfTwo: boolean }>(page, "PATCH", "/v1/settings", { bestOfTwo: true });
    expect(pro.status).toBe(200);
    await page.goto("/app/settings#account");
    await expect(page.getByTestId("settings-plan")).toContainText("Pro", { timeout: BOOT_TIMEOUT });
    await expect(page.getByTestId("upgrade-keepAwake")).toHaveCount(0);
    await shot(page, "B5", "live-settings-pro", info, { fullPage: true });

    // Cleanup: cancel at period end so test subscriptions don't pile up.
    await page.goto("/app/billing");
    await page.getByTestId("cancel-plan").click();
    await page.getByTestId("confirm-cancel").click();
    await expect(page.getByTestId("ends-line")).toBeVisible({ timeout: 60_000 });
    await sleepInstance(page);
  });
});
