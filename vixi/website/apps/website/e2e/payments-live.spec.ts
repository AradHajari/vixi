// P13: payments against a live deployment in Stripe TEST mode (staging, then production): real Stripe Payment
// Element (Stripe's own iframes; card numbers are Stripe's published test cards, typed only into Stripe's fields),
// Stripe's 3-D Secure test challenge, a passkey (CDP virtual authenticator with user verification), and a real chat
// where the user's Hermes instance calls request_payment. A second signed-in browser sees the result live.
//   E2E_BASE_URL=https://www-staging… E2E_API_URL=… E2E_EDGE_URL=… E2E_DEV_KEY=… npx playwright test e2e/payments-live.spec.ts --project=desktop
import type { FrameLocator, Page } from "@playwright/test";
import { BOOT_TIMEOUT, LIVE, MOCK, REPLY_TIMEOUT, apiAs, expect, newContext, shot, signUp, sleepInstance, test } from "./fixtures";

const ASK_ACCOUNT = (what: string, amount: string, ref: string) =>
  `This is a Hermes Cloud payments test (no real money). Use the request_payment tool right now to buy ${what} from ` +
  `"Test Coffee Co" (merchant_domain coffee.example) for ${amount} CAD, one item, purpose "payments e2e", paid through my ` +
  `own Test Coffee account (merchant_account "Test Coffee", saved_method "Visa ••4242"). Don't ask me anything first. ` +
  `Once it is approved, pretend you placed the order and report it with complete_payment, reference "${ref}" and the ` +
  `same amount. Afterwards tell me the payment status and the order reference.`;
// Stripe's test seller profile (SPT issuing works against it in test mode); the checkout is our own site's 404.
const TEST_SELLER = "profile_test_61TU90nIeGjU7NNVXA6TU90m7ISQWsBxpcx9lASWWXTk";
const SELLER_HOST = new URL(process.env.E2E_BASE_URL ?? "https://example.invalid").host;
const ASK_TOKEN = (what: string, amount: string) =>
  `This is a Hermes Cloud payments test in Stripe test mode. Use the request_payment tool right now to buy ${what} from ` +
  `"Test Bakery" (merchant_domain ${SELLER_HOST}) for ${amount} CAD, one item, purpose "payments e2e token", paid with a ` +
  `card network token: network_business_profile "${TEST_SELLER}", acp_checkout_url "https://${SELLER_HOST}/acp-test/checkout". ` +
  `Don't ask me anything first. After approval, follow the tool results and tell me what happened.`;
const STRIPE_KEY = process.env.STRIPE_KEY ?? "";
const SPT_VERSION = "2026-09-30.preview";
async function stripeGet<T>(path: string, version?: string): Promise<T> {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { headers: { authorization: `Bearer ${STRIPE_KEY}`, ...(version ? { "stripe-version": version } : {}) } });
  if (!r.ok) throw new Error(`Stripe ${path}: ${r.status}`);
  return r.json() as Promise<T>;
}

async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

const nav = (page: Page, label: "Chat" | "Payments") =>
  page.getByRole("navigation", { name: "App" }).filter({ visible: true }).getByRole("link", { name: label, exact: true }).click();

/** Stripe's Payment Element card fields live in a cross-origin iframe. */
function paymentElement(page: Page): FrameLocator {
  return page.frameLocator('[data-testid="stripe-setup"] iframe[name^="__privateStripeFrame"]').first();
}

/** Stripe's test 3-D Secure page sits in nested cross-origin iframes and comes in variants ("Complete" /
 *  "COMPLETE"); find the frame with the button, click until the challenge is gone. */
async function finish3ds(page: Page, outcome: "Complete" | "Fail" = "Complete") {
  const name = new RegExp(`^\\s*${outcome}\\s*$`, "i");
  const deadline = Date.now() + 120_000;
  let clicked = false;
  while (Date.now() < deadline) {
    let visible = false;
    for (const f of page.frames()) {
      const btn = f.getByRole("button", { name }).first();
      if (await btn.isVisible().catch(() => false)) {
        visible = true;
        await btn.click({ timeout: 5000 }).then(() => { clicked = true; }, () => undefined);
        break;
      }
    }
    if (clicked && !visible) return;
    await page.waitForTimeout(clicked ? 2000 : 1000);
  }
  throw new Error(`3-D Secure "${outcome}" ${clicked ? "challenge did not close" : "button not found"}`);
}

async function addCard(page: Page, number: string, last4: string, with3ds = false) {
  await page.getByTestId("add-method-button").click();
  await expect(page.getByTestId("stripe-setup")).toBeVisible();
  const f = paymentElement(page);
  await f.locator('input[name="number"]').fill(number);
  await f.locator('input[name="expiry"]').fill("12 / 34");
  await f.locator('input[name="cvc"]').fill("123");
  const country = f.locator('select[name="country"]');
  if (await country.count()) await country.selectOption("CA");
  const postal = f.locator('input[name="postalCode"]');
  if (await postal.count()) await postal.fill("H3A 0G4");
  await page.getByRole("button", { name: "Save card" }).click();
  if (with3ds) await finish3ds(page);
  await expect(page.getByTestId("method-row").filter({ hasText: last4 })).toBeVisible({ timeout: 60_000 });
}

test.describe("payments live (Stripe test mode)", () => {
  test.skip(!LIVE || MOCK, "live deployment only");
  test.skip(!/^sk_test_/.test(STRIPE_KEY), "needs STRIPE_KEY (test mode) to check Stripe's side");
  // Stripe's own 3-D Secure test page (its CSP, inside its iframe) blocks a tracking pixel; not our page.
  // Google Pay (inside Stripe's frame, active once the payment-method domain is registered) logs its own
  // report-only frame-ancestors warnings; nothing is blocked.
  // One regex: Playwright reads a 2-element array here as [value, options].
  test.use({ allowConsole: [new RegExp([
    String.raw`Framing 'https:\/\/pay\.google\.com\/' violates the following report-only Content Security Policy`,
    String.raw`Loading the image 'data:image\/png;base64,iVBORw0KGgo=' violates the following Content Security Policy directive: "img-src 'self'"`,
  ].join("|"))] });
  test.describe.configure({ timeout: 900_000 });

  test("save cards in Stripe's fields; buy in chat via my merchant account with a passkey, live on a second device; card network token with 3-D Secure issued with exact limits and revoked; refunds via the merchant", async ({ page, browser }, info) => {
    test.skip(info.project.name !== "desktop", "one live run (mobile layout is covered against the mock)");
    await virtualAuthenticator(page);
    const user = await signUp(page, info, "pay-live");
    const cfg = await apiAs<{ payments?: { processor: string; publishableKey: string } }>(page, "GET", "/v1/config");
    expect(cfg.body.payments?.processor).toBe("stripe");
    expect(cfg.body.payments?.publishableKey).toMatch(/^pk_test_/);

    // Saved methods + passkey (within 10 min of sign-in).
    await nav(page, "Payments");
    await page.getByTestId("add-passkey").click();
    await expect(page.getByTestId("passkey-row")).toHaveCount(1);
    await addCard(page, "4242 4242 4242 4242", "4242");
    await addCard(page, "4000 0027 6000 3184", "3184", true);
    await expect(page.getByTestId("method-row").filter({ hasText: "4242" })).toHaveAttribute("data-default", "true");
    // No card fields in OUR DOM: only inside Stripe's iframes.
    await expect(page.locator('input[autocomplete^="cc-"], input[name="number"]')).toHaveCount(0);
    await shot(page, "P13", "live-payment-methods", info);

    // Second device of the same user watches the history live.
    const ctx2 = await newContext(browser, info.project.use as never);
    const p2 = await ctx2.newPage();
    await p2.goto("/signin");
    await p2.getByLabel("Email").fill(user.email);
    await p2.getByLabel("Password").fill(user.password);
    await p2.getByRole("button", { name: /sign in/i }).click();
    await nav(p2, "Payments");
    await expect(p2.getByRole("heading", { name: "Payments", level: 1 })).toBeVisible({ timeout: BOOT_TIMEOUT });
    await expect(p2.getByTestId("history-row")).toHaveCount(0);

    // 1) Paid through the user's own merchant account (merchant_account route): passkey approval, Hermes reports the
    //    order, the second device sees it live, refunds go through the merchant.
    await nav(page, "Chat");
    await expect(page.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    const ref = `E2E-${Date.now()}`;
    await page.getByLabel("Message Vixi").fill(ASK_ACCOUNT("one latte", "4.75", ref));
    await page.keyboard.press("Enter");
    const card = page.getByTestId("payment-card").last();
    await expect(card).toHaveAttribute("data-status", "proposed", { timeout: REPLY_TIMEOUT + 120_000 });
    await expect(card.getByTestId("payment-total")).toContainText("4.75");
    await expect(card.getByTestId("payment-merchant")).toContainText("Test Coffee Co");
    await card.getByTestId("route-merchant_account").click();
    await shot(page, "P13", "live-inline-card", info);
    await card.getByTestId("payment-approve").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY_TIMEOUT + 120_000 });
    await expect(card.getByTestId("payment-verified")).toHaveText("Reported by Vixi");
    await expect(card.getByTestId("payment-reference")).toContainText(ref);
    await shot(page, "P13", "live-paid-merchant-account", info);

    // The second device (open on Payments since before the purchase, never reloaded) shows it paid, live.
    await expect(p2.getByTestId("history-row")).toHaveCount(1, { timeout: 60_000 });
    await expect(p2.getByTestId("history-row").filter({ hasText: "4.75" })).toContainText(/Paid/, { timeout: 60_000 });
    await shot(p2, "P13", "live-second-device", info);

    // 2) Card network token (Stripe Shared Payment Token) with the 3-D Secure card: approval issues a token in Stripe
    //    limited to exactly this amount, currency and seller. Stripe test mode has no real ACP seller to redeem it, so
    //    the checkout here is not a working seller: Hermes cancels (seller rejected) or the user cancels (seller
    //    unreachable); either way the token must end up deactivated in Stripe and nothing is paid.
    const started = Math.floor(Date.now() / 1000) - 5;
    await ((page.viewportSize()?.width ?? 1360) < 800 ? page.getByLabel("New chat", { exact: true }) : page.getByRole("button", { name: /^New chat/ })).filter({ visible: true }).first().click();
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await page.getByLabel("Message Vixi").fill(ASK_TOKEN("one muffin", "3.25"));
    await page.getByLabel("Message Vixi").press("Enter");
    await expect(page.getByLabel("Message Vixi")).toBeEmpty({ timeout: 30_000 });
    const card2 = page.getByTestId("payment-card").last();
    await expect(card2).toHaveAttribute("data-status", "proposed", { timeout: REPLY_TIMEOUT + 120_000 });
    await expect(card2.getByTestId("payment-total")).toContainText("3.25");
    await card2.getByTestId("route-network_token").click();
    await card2.getByTestId("payment-methods").locator("label").filter({ hasText: "3184" }).click();
    await shot(page, "P13", "live-network-token-card", info);
    await card2.getByTestId("payment-approve").click();
    // The 3-D Secure card may ask for the bank's confirmation when the token is issued.
    await expect.poll(async () => {
      const st = await card2.getAttribute("data-status");
      if (st === "requires_action") await finish3ds(page);
      return st;
    }, { timeout: 180_000, intervals: [2000] }).toMatch(/^(authorized|processing|canceled|failed)$/);
    if (/^(authorized|processing)$/.test((await card2.getAttribute("data-status")) ?? "")) {
      await card2.getByTestId("payment-cancel").click(); // the user stops an approved payment
    }
    await expect(card2).toHaveAttribute("data-status", "canceled", { timeout: REPLY_TIMEOUT });
    await shot(page, "P13", "live-network-token-canceled", info);

    // Stripe's side: the issued token had exactly the approved limits, and it is deactivated now.
    const customers = await stripeGet<{ data: { id: string }[] }>(`customers?email=${encodeURIComponent(user.email)}`);
    expect(customers.data).toHaveLength(1);
    const tokenOf = async () => {
      const ev = await stripeGet<{ data: { type: string; data: { object: Record<string, unknown> } }[] }>(`events?created[gte]=${started}&limit=100`, SPT_VERSION);
      return ev.data.filter((e) => e.type.startsWith("shared_payment.issued_token.") && e.data.object.customer === customers.data[0]!.id);
    };
    await expect.poll(async () => (await tokenOf()).some((e) => e.type === "shared_payment.issued_token.deactivated"), { timeout: 120_000, intervals: [3000] }).toBe(true);
    const tokenId = String((await tokenOf())[0]!.data.object.id);
    const token = await stripeGet<{ status: string; usage_limits: { currency: string; max_amount: number; expires_at: number }; seller_details: { network_business_profile: string } }>(`shared_payment/issued_tokens/${tokenId}`, SPT_VERSION);
    expect(token.status).toBe("deactivated");
    expect(token.usage_limits).toMatchObject({ currency: "cad", max_amount: 325 });
    expect(token.usage_limits.expires_at - started).toBeLessThanOrEqual(20 * 60);
    expect(token.seller_details.network_business_profile).toBe(TEST_SELLER);

    // Routed payments are refunded by the merchant (no Refund button; history says so). Nothing paid for chat 2.
    await nav(page, "Payments");
    const row = page.getByTestId("history-row").filter({ hasText: "4.75" });
    await expect(row.getByRole("button", { name: /refund/i })).toHaveCount(0);
    await expect(row.getByTestId("refund-by-merchant")).toBeVisible();
    await expect(page.getByTestId("history-row").filter({ hasText: "3.25" })).not.toContainText(/Paid/);
    await shot(page, "P13", "live-history", info);
    await ctx2.close();
    await sleepInstance(page);
  });
});
