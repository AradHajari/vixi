// P8 + R3: payments on the web against the mock API in fake-processor mode (docs/PAYMENTS.md "Fake processor" and
// "Payment routes (v3)": route picker, card network token / Duffel balance / account at the merchant).
// Runs in both projects: desktop (1360×860) and mobile (Pixel 7 at 375×812). Passkeys use a CDP virtual
// authenticator with user verification. Pages run on http://localhost (browsers reject IP addresses as WebAuthn
// RP IDs). Never types card numbers anywhere: the fake processor's test cards are buttons.
import type { Browser, BrowserContext, Page, TestInfo } from "@playwright/test";
import { BOOT_TIMEOUT, MOCK, apiAs, expect, gotoTab, isMobile, newContext, readyComposer, settingsSection, shot, test as base, uniqueEmail } from "./fixtures";

const ORIGIN = (process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`).replace("127.0.0.1", "localhost");
const REPLY = 20_000;

interface Account { page: Page; context: BrowserContext; email: string; password: string; stripeRequests: string[] }

async function payContext(browser: Browser, info: TestInfo) {
  const use = info.project.use as Parameters<typeof newContext>[1];
  return newContext(browser, { ...use, baseURL: ORIGIN, viewport: isMobile(info) ? { width: 375, height: 812 } : use.viewport });
}

/** A platform authenticator with user verification (Touch ID / Windows Hello stand-in). */
async function virtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

/** Sign-up without asserting the brief "Creating your Vixi…" screen (auth.spec covers it; here it only adds flake). */
async function quickSignUp(page: Page, info: TestInfo) {
  const email = uniqueEmail("pay", info);
  const password = "correct-horse-42";
  await page.goto("/signup");
  await page.getByLabel("Name").fill("Pay Tester");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create my Vixi" }).click();
  await readyComposer(page); // a new account lands on the first-run screen, which hides the composer
  return { email, password };
}

/** Evidence screenshot once toasts have faded (they'd cover the UI being documented). */
async function snap(page: Page, name: string, info: TestInfo, opts: { fullPage?: boolean; task?: string } = {}) {
  await expect(page.locator('[aria-live="polite"] > [role="status"]')).toHaveCount(0, { timeout: 6000 });
  // Evidence for the current task only (evidence/P8 is the historical P8 record; don't overwrite it on reruns).
  await shot(page, opts.task ?? R3, name, info, opts);
}
const R3 = process.env.E2E_EVIDENCE_TASK ?? "R3/web";

function trackStripe(page: Page, list: string[]) {
  page.on("request", (r) => { if (/stripe\.com|stripe\.network|link\.com/.test(r.url())) list.push(r.url()); });
}

const test = base.extend<{ acct: Account }>({
  acct: async ({ browser, watch }, use, info) => {
    const context = await payContext(browser, info);
    const page = await context.newPage();
    watch(page);
    const stripeRequests: string[] = [];
    trackStripe(page, stripeRequests);
    await virtualAuthenticator(page);
    const creds = await quickSignUp(page, info);
    await use({ page, context, ...creds, stripeRequests });
    expect(stripeRequests, "no network calls to Stripe in fake mode").toEqual([]);
    await context.close();
  },
});

test.describe("payments (fake processor)", () => {
  test.skip(!MOCK, "fake-processor flows run against the mock; live Stripe test mode is covered by P13");
  test.describe.configure({ timeout: 120_000 });

  async function nav(page: Page, label: "Chat" | "Payments" | "Settings") {
    await gotoTab(page, label); // the rail's links by today's names; waits for the page before a caller sets a hash
  }
  async function openPayments(page: Page) {
    await nav(page, "Payments");
    await expect(page.getByRole("heading", { name: "Payments", level: 1 })).toBeVisible();
  }
  async function addCard(page: Page, card: "visa" | "visa_3ds" | "declined", label: RegExp) {
    await page.getByTestId("add-method-button").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Test mode: pick a test card")).toBeVisible();
    await dialog.getByTestId(`test-card-${card}`).click();
    await expect(dialog).toHaveCount(0);
    // The row is the durable signal (the "… saved" toast only lasts 4 s, which a loaded machine can miss).
    await expect(page.getByTestId("method-row").filter({ hasText: label.source.replace(/\D/g, "") })).toBeVisible();
  }
  async function addPasskey(page: Page) {
    await page.getByTestId("add-passkey").click();
    await expect(page.getByTestId("passkey-row")).toHaveCount(1);
  }
  /** Card + passkey through the UI, like a user would before buying. */
  async function ready(page: Page, card: "visa" | "visa_3ds" | "declined" = "visa") {
    await openPayments(page);
    await addCard(page, card, card === "visa_3ds" ? /3184 saved/ : card === "declined" ? /0002 saved/ : /4242 saved/);
    await addPasskey(page);
    await nav(page, "Chat");
    await expect(page.getByLabel("Message Vixi")).toBeVisible();
  }
  async function buy(page: Page, text = "Please buy me a coffee from the place downstairs") {
    await page.getByLabel("Message Vixi").fill(text);
    await page.keyboard.press("Enter");
    const card = page.getByTestId("payment-card").last();
    await expect(card).toHaveAttribute("data-status", "proposed", { timeout: REPLY });
    return card;
  }
  const lastAnswer = (page: Page) => page.locator('li[data-role="assistant"]').last();

  test("payment methods: add a normal and a 3-D Secure card, set default, remove", async ({ acct: { page } }, info) => {
    await openPayments(page);
    await expect(page.getByTestId("test-mode")).toBeVisible();
    await addCard(page, "visa", /Visa ••4242 saved/);
    await addCard(page, "visa_3ds", /Visa ••3184 saved/);
    const rows = page.getByTestId("method-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "4242" })).toHaveAttribute("data-default", "true");
    await expect(rows.filter({ hasText: "4242" })).toContainText("Default");
    await expect(rows.filter({ hasText: "3184" })).toContainText(/Expires 12\/\d\d/);
    // No card-number fields anywhere (SAQ A): only processor-hosted fields, and none in fake mode.
    await page.getByTestId("add-method-button").click();
    await expect(page.locator('input[autocomplete^="cc-"], input[name*="card" i], input[inputmode="numeric"]')).toHaveCount(0);
    await snap(page, "add-card-dialog", info);
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await snap(page, "payment-methods", info, { fullPage: true });

    await rows.filter({ hasText: "3184" }).getByRole("button", { name: "Set default" }).click();
    await expect(page.getByText("Visa ••3184 is now your default")).toBeVisible();
    await expect(rows.filter({ hasText: "3184" })).toHaveAttribute("data-default", "true");
    await expect(rows.filter({ hasText: "4242" })).toHaveAttribute("data-default", "false");
    await rows.filter({ hasText: "4242" }).getByRole("button", { name: /Remove/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("3184");
    await page.reload();
    await expect(page.getByTestId("method-row")).toHaveCount(1, { timeout: BOOT_TIMEOUT });

    // Settings links here.
    await nav(page, "Settings");
    await settingsSection(page, "spending");
    await page.getByTestId("settings-payments-link").click();
    await expect(page).toHaveURL(/\/app\/payments$/);
  });

  test("buy in chat → inline card → first passkey → approve → paid, receipt, history", async ({ acct: { page } }, info) => {
    await openPayments(page);
    await addCard(page, "visa", /4242 saved/);
    await nav(page, "Chat");
    const card = await buy(page);
    // At the request_payment step of the assistant message that proposed it.
    await expect(lastAnswer(page).getByTestId("tool-group").filter({ hasText: /Request(?:ing|ed) a payment/ })).toHaveAttribute("data-status", "running");
    await expect(lastAnswer(page).getByTestId("payment-card")).toHaveCount(1);
    await expect(card.getByTestId("payment-merchant")).toHaveText("Test Coffee Co");
    await expect(card).toContainText("test.example");
    await expect(card.getByTestId("payment-new-merchant")).toBeVisible();
    await expect(card.getByTestId("payment-items")).toContainText("2 × Oat latte");
    await expect(card.getByTestId("payment-items")).toContainText("$5.50 each");
    await expect(card.getByTestId("payment-items")).toContainText("1 × Blueberry muffin");
    await expect(card.getByTestId("payment-total")).toHaveText("$14.75");
    await expect(card.getByTestId("payment-countdown")).toContainText(/Expires in 1[45]:\d\d/);
    // How to pay: card network token (preferred by default) or the user's account at the merchant; no Duffel offer here.
    const routes = card.getByTestId("payment-routes");
    await expect(card.getByRole("group", { name: "How to pay" })).toBeVisible();
    await expect(routes.getByRole("radio")).toHaveCount(2);
    await expect(routes.getByRole("radio", { name: "Card network token · Visa ••4242" })).toBeChecked();
    await expect(routes.getByRole("radio", { name: "Your Test Coffee Co account · card on file" })).not.toBeChecked();
    await expect(card.getByTestId("route-merchant_api")).toHaveCount(0);
    await expect(card.getByTestId("payment-methods").getByRole("radio", { name: /Visa ••4242/ })).toBeChecked();
    await expect(card.getByTestId("payment-route-hint")).toHaveText("Paid with your saved Vixi card through a one-time token for at most $14.75; Test Coffee Co never sees your card number.");
    await card.scrollIntoViewIfNeeded();
    await snap(page, "inline-card-pending", info);

    await card.getByTestId("payment-approve").click();
    // No passkey yet: guided setup, then Continue runs the passkey check for this payment.
    const dialog = page.getByTestId("passkey-dialog");
    await expect(dialog).toBeVisible();
    await page.getByTestId("passkey-create").click();
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Passkey ready" })).toBeVisible();
    await page.getByTestId("passkey-continue").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(card.getByTestId("payment-status-text")).toHaveText("Paid $14.75 at Test Coffee Co");
    await expect(card).toContainText("Paid with Visa ••4242");
    await expect(card.getByTestId("payment-verified")).toHaveText("Confirmed by Stripe");
    await expect(card.getByTestId("payment-reference")).toHaveText(/^Order MOCK-[0-9A-F]{8}$/);
    await expect(card.getByTestId("payment-receipt")).toHaveAttribute("href", /\/__mock\/receipt\/pay_/);
    await expect(card.getByTestId("payment-receipt")).toHaveAttribute("rel", "noopener noreferrer");
    await expect(lastAnswer(page).getByTestId("assistant-text")).toContainText("I paid $14.75 to Test Coffee Co with Visa ••4242", { timeout: REPLY });
    await expect(lastAnswer(page)).toHaveAttribute("data-status", "done");
    await snap(page, "inline-card-paid", info);

    // Survives a reload (history + payments list), still placed at the tool step.
    await page.reload();
    await expect(lastAnswer(page).getByTestId("payment-card")).toHaveAttribute("data-status", "succeeded", { timeout: BOOT_TIMEOUT });

    await lastAnswer(page).getByTestId("payment-history-link").click();
    await expect(page).toHaveURL(/\/app\/payments#payment-pay_/);
    const row = page.getByTestId("history-row").first();
    await expect(row).toHaveAttribute("data-status", "succeeded");
    await expect(row).toContainText("Test Coffee Co");
    await expect(row).toContainText("Visa ••4242");
    await expect(row.getByTestId("history-amount")).toHaveText("$14.75");
    await expect(page.getByTestId("passkey-row")).toHaveCount(1);
    await expect(page.getByTestId("passkey-row")).not.toContainText("last used never");
  });

  test("decline in chat: nothing charged, Vixi says so", async ({ acct: { page } }) => {
    await ready(page);
    const card = await buy(page);
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(card).toHaveAttribute("data-status", "declined");
    await expect(card.getByTestId("payment-status-text")).toHaveText("You declined — nothing was charged");
    await expect(card.getByTestId("payment-approve")).toHaveCount(0);
    await expect(lastAnswer(page).getByTestId("assistant-text")).toContainText("You declined the $14.75 payment", { timeout: REPLY });
  });

  test("over the per-purchase limit: one passkey raises the limit and approves", async ({ acct: { page } }, info) => {
    await ready(page);
    const card = await buy(page, "buy me a new laptop for $250");
    await expect(card.getByTestId("payment-total")).toHaveText("$250.00");
    await expect(card.getByTestId("payment-over-limit")).toContainText("$250.00 is above your per-purchase limit of $100.00.");
    await expect(card.getByTestId("payment-change-limits")).toHaveText("Change limits");
    await expect(card.getByTestId("payment-approve")).toHaveText(/Raise limit and approve \$250\.00/);
    await expect(card.getByTestId("payment-raise-note")).toHaveText(/per-purchase limit becomes \$250\.00|limits become \$250\.00 per purchase/);
    await snap(page, "over-limit", info);
    await card.getByTestId("payment-approve").click();
    await expect(card).not.toHaveAttribute("data-status", "proposed", { timeout: REPLY });
    await expect(card.getByRole("alert")).toHaveCount(0);
    expect((await apiAs<{ spendCapPerTxn: number }>(page, "GET", "/v1/settings")).body.spendCapPerTxn).toBe(250);
  });

  test("an unapproved request expires (countdown → Expired)", async ({ acct: { page } }) => {
    await ready(page);
    await page.getByLabel("Message Vixi").fill("hello there");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\?s=/);
    await expect(lastAnswer(page)).toHaveAttribute("data-status", "done", { timeout: REPLY });
    const sessionId = new URL(page.url()).searchParams.get("s")!;
    const r = await apiAs<{ id: string }>(page, "POST", "/v1/test/payments", { sessionId, ttlMs: 4000, merchant: { name: "Quick Expire Ltd", domain: "expire.example" }, purpose: "A request nobody approves", amountMinor: 999, currency: "CAD" });
    expect(r.status).toBe(201);
    const card = page.locator(`[data-testid="payment-card"][data-payment-id="${r.body.id}"]`);
    await expect(card).toHaveAttribute("data-status", "proposed");
    await expect(card.getByTestId("payment-countdown")).toContainText(/Expires in 0:0\d/);
    await expect(card).toHaveAttribute("data-status", "expired", { timeout: 8000 });
    await expect(card.getByTestId("payment-status-text")).toHaveText("Expired — nothing was charged");
    await expect(card.getByTestId("payment-approve")).toHaveCount(0);
  });

  test("3-D Secure: bank confirmation completes, and a failed one fails with a reason", async ({ acct: { page } }, info) => {
    await ready(page, "visa_3ds");
    const card = await buy(page);
    await card.getByTestId("payment-approve").click();
    const bank = page.getByTestId("bank-dialog");
    await expect(bank).toBeVisible({ timeout: REPLY });
    await expect(bank).toContainText("$14.75");
    await expect(bank).toContainText("Visa ••3184");
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Bank confirmation" })).toBeVisible();
    await expect(card).toHaveAttribute("data-status", "requires_action");
    await snap(page, "3ds-dialog", info);
    await page.getByTestId("bank-complete").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(card.getByTestId("payment-status-text")).toHaveText("Paid $14.75 at Test Coffee Co");
    await expect(card.getByTestId("payment-verified")).toHaveText("Confirmed by Stripe");
    await expect(card).toContainText("Paid with Visa ••3184");
    await expect(lastAnswer(page)).toHaveAttribute("data-status", "done", { timeout: REPLY });

    const second = await buy(page, "pay for another coffee please");
    await second.getByTestId("payment-approve").click();
    await expect(page.getByTestId("bank-dialog")).toBeVisible({ timeout: REPLY });
    await page.getByTestId("bank-fail").click();
    await expect(second).toHaveAttribute("data-status", "failed", { timeout: REPLY });
    await expect(second.getByTestId("payment-status-text")).toHaveText(/Failed: Your bank couldn’t confirm|Failed: Your bank couldn't confirm/);
    await expect(lastAnswer(page).getByTestId("assistant-text")).toContainText("Nothing was charged", { timeout: REPLY });
  });

  test("3-D Secure left open can be resumed with Continue; a declining card fails cleanly", async ({ acct: { page } }) => {
    await ready(page, "visa_3ds");
    const card = await buy(page);
    await card.getByTestId("payment-approve").click();
    await expect(page.getByTestId("bank-dialog")).toBeVisible({ timeout: REPLY });
    await page.keyboard.press("Escape");
    await expect(card).toHaveAttribute("data-status", "requires_action");
    await expect(card.getByTestId("payment-status-text")).toHaveText("Confirm with your bank");
    await card.getByTestId("payment-continue").click();
    await page.getByTestId("bank-complete").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(lastAnswer(page)).toHaveAttribute("data-status", "done", { timeout: REPLY });

    await openPayments(page);
    await addCard(page, "declined", /0002 saved/);
    await nav(page, "Chat");
    const next = await buy(page, "buy one more coffee");
    // Pick the card the way a person does, on its row (the radio itself is visually hidden inside it); the radio follows.
    const declining = next.getByTestId("payment-methods").getByRole("radio", { name: /••0002/ });
    await next.getByTestId("payment-methods").getByText("Visa ••0002").click();
    await expect(declining).toBeChecked();
    await next.getByTestId("payment-approve").click();
    await expect(next).toHaveAttribute("data-status", "failed", { timeout: REPLY });
    await expect(next.getByTestId("payment-status-text")).toHaveText("Failed: Your card was declined.");
  });

  test("two devices: approving on one updates the other live; banner on other pages", async ({ acct, browser }, info) => {
    const { page, email, password } = acct;
    await ready(page);
    const card = await buy(page);
    const chatUrl = page.url();

    // Second device (same user), on another page first (Devices): the banner points at the waiting payment. Not on
    // Payments: there the banner is hidden on purpose, its Waiting section shows the rows (see the test below).
    const other = await payContext(browser, info);
    const p2 = await other.newPage();
    const stripe2: string[] = [];
    trackStripe(p2, stripe2);
    await p2.goto("/signin");
    await p2.getByLabel("Email").fill(email);
    await p2.getByLabel("Password").fill(password);
    await p2.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(p2.getByLabel("Message Vixi")).toBeVisible({ timeout: BOOT_TIMEOUT });
    await p2.goto("/app/devices");
    const banner = p2.getByTestId("payments-banner");
    await expect(banner).toContainText("Approve a payment: $14.75 to Test Coffee Co");
    await snap(p2, "banner", info);
    await banner.getByRole("button", { name: /Review payment/ }).click();
    await expect(p2).toHaveURL(chatUrl);
    const card2 = p2.getByTestId("payment-card").last();
    await expect(card2).toHaveAttribute("data-status", "proposed");
    await expect(p2.getByTestId("payments-banner")).toHaveCount(0); // shown inline here instead

    await card.getByTestId("payment-approve").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(card2).toHaveAttribute("data-status", "succeeded", { timeout: 10_000 });
    await expect(card2.getByTestId("payment-receipt")).toBeVisible();
    // Cards added on one device show up on the other (WS payment_method → refetch).
    await openPayments(page);
    await expect(page.getByTestId("method-row")).toHaveCount(1);
    await openPayments(p2); // through the menu on a phone (the nav is in the drawer there)
    await addCard(p2, "visa_3ds", /3184 saved/);
    await expect(page.getByTestId("method-row")).toHaveCount(2);
    await expect(page.getByTestId("method-row").filter({ hasText: "3184" })).toBeVisible();
    expect(stripe2).toEqual([]);
    await other.close();
  });

  test("a payment without a chat opens in an approval sheet from the banner", async ({ acct: { page } }) => {
    await ready(page);
    const r = await apiAs<{ id: string }>(page, "POST", "/v1/test/payments", { merchant: { name: "Ferry Co", domain: "ferry.example" }, purpose: "Ferry ticket, 1 adult", amountMinor: 1890, currency: "CAD", items: [{ name: "Adult ticket", quantity: 1, unitAmountMinor: 1890 }] });
    expect(r.status).toBe(201);
    const banner = page.getByTestId("payments-banner");
    await expect(banner).toContainText("$18.90 to Ferry Co");
    await banner.getByRole("button", { name: /Review payment/ }).click();
    const sheet = page.getByRole("dialog");
    const card = sheet.getByTestId("payment-card");
    await expect(card).toHaveAttribute("data-status", "proposed");
    await card.getByTestId("payment-approve").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(banner).toHaveCount(0);
  });

  test("the banner is hidden on Payments (its Waiting section shows the rows); Settings follows a raise from the sheet", async ({ acct: { page } }) => {
    await ready(page);
    const r = await apiAs<{ id: string }>(page, "POST", "/v1/test/payments", { merchant: { name: "Ferry Co", domain: "ferry.example" }, purpose: "Ferry", amountMinor: 25000, currency: "CAD", items: [{ name: "Ticket", quantity: 1, unitAmountMinor: 25000 }] });
    expect(r.status).toBe(201);
    await expect(page.getByTestId("payments-banner")).toBeVisible();
    await openPayments(page);
    await expect(page.getByTestId("payments-banner")).toHaveCount(0);
    await nav(page, "Settings");
    await settingsSection(page, "spending"); // the limits live in their own section
    const sheetOpen = page.getByTestId("payments-banner").getByRole("button", { name: /Review payment/ }).click();
    await sheetOpen;
    await page.getByRole("dialog").getByTestId("payment-approve").click(); // Raise limit and approve
    await expect(page.locator("#cap-per")).toHaveValue("250", { timeout: REPLY });
  });

  test("routed payments: no Refund button in history, the merchant refunds (server refuses too)", async ({ acct: { page } }, info) => {
    await ready(page);
    const card = await buy(page);
    await card.getByTestId("payment-approve").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await openPayments(page);
    const row = page.getByTestId("history-row").first();
    await expect(row).toHaveAttribute("data-status", "succeeded");
    await expect(row).toContainText("Visa ••4242");
    await expect(row.getByTestId("history-verified")).toHaveText("Confirmed by Stripe");
    await expect(row).toContainText(/Order MOCK-/);
    await expect(row.getByRole("button", { name: "Refund" })).toHaveCount(0);
    await expect(row.getByTestId("refund-by-merchant")).toHaveText("Refunds go through the merchant — ask Vixi to request one.");
    await expect(row.getByRole("link", { name: "Receipt" })).toBeVisible();
    const id = await row.getAttribute("data-payment-id");
    const r = await apiAs<{ error: { code: string } }>(page, "POST", `/v1/payments/${id}/refund`, {});
    expect([r.status, r.body.error.code]).toEqual([409, "refund_by_merchant"]);
    await snap(page, "history", info, { fullPage: true });
  });

  test("route picker: switch to my account at the merchant → card picker hidden → approved → Reported by Vixi", async ({ acct: { page } }, info) => {
    await ready(page);
    const card = await buy(page);
    const routes = card.getByTestId("payment-routes");
    await expect(routes.getByRole("radio", { name: "Card network token · Visa ••4242" })).toBeChecked();
    await expect(card.getByTestId("payment-methods")).toBeVisible();
    await card.scrollIntoViewIfNeeded();
    await snap(page, "route-picker-network-token", info, { task: R3 });
    // Keyboard: arrow keys move between the radios of the fieldset.
    await routes.getByRole("radio", { name: /Card network token/ }).focus();
    await page.keyboard.press("ArrowDown");
    const acct = routes.getByRole("radio", { name: "Your Test Coffee Co account · card on file" });
    await expect(acct).toBeChecked();
    await expect(acct).toBeFocused();
    await expect(card.getByTestId("payment-methods")).toHaveCount(0);
    await expect(card.getByTestId("payment-route-hint")).toHaveText("Paid with Test Coffee Co’s own saved card on its site, not a Vixi card. Vixi places the order only after you approve, and stops if the item or price differs.");
    await snap(page, "route-picker-merchant-account", info, { task: R3 });
    await card.getByTestId("payment-approve").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(card.getByTestId("payment-status-text")).toHaveText("Paid $14.75 at Test Coffee Co");
    await expect(card.getByTestId("payment-verified")).toHaveText("Reported by Vixi");
    await expect(card.getByTestId("payment-via")).toHaveText("In your Test Coffee Co account");
    await expect(card).not.toContainText("Paid with Visa");
    await expect(card.getByTestId("payment-reference")).toHaveText(/^Order MOCK-/);
    await expect(card.getByTestId("payment-receipt")).toBeVisible();
    await expect(lastAnswer(page).getByTestId("assistant-text")).toContainText("I paid $14.75 to Test Coffee Co in your Test Coffee Co account (order MOCK-", { timeout: REPLY });
    await snap(page, "merchant-account-paid", info, { task: R3 });
  });

  test("flight: the Duffel balance route (after connecting Duffel) → Verified with Duffel", async ({ acct: { page } }, info) => {
    await ready(page);
    expect((await apiAs(page, "POST", "/v1/connections/duffel/complete", {})).status).toBe(200);
    const card = await buy(page, "Book me a flight to Seattle");
    await expect(card.getByTestId("payment-merchant")).toHaveText("Mock Air");
    // What Duffel confirmed for the offer and who flies: read-only, part of what the passkey approves.
    await expect(card.getByTestId("payment-flight-slice")).toHaveText(["YVR → SEA · AC 8095 · 2026-11-12 10:20"]);
    await expect(card.getByTestId("payment-passengers")).toHaveText("Passenger: Pay Tester");
    await expect(card.getByTestId("payment-flight").locator("input, select, textarea")).toHaveCount(0);
    const routes = card.getByTestId("payment-routes");
    await expect(routes.getByRole("radio")).toHaveCount(2);
    await expect(routes.getByRole("radio", { name: "Card network token · Visa ••4242" })).toBeChecked();
    await routes.getByText("Your Duffel balance · Flights via Duffel").click();
    await expect(routes.getByRole("radio", { name: "Your Duffel balance · Flights via Duffel" })).toBeChecked();
    await expect(card.getByTestId("payment-methods")).toHaveCount(0);
    await expect(card.getByTestId("payment-route-hint")).toHaveText("Paid from your Duffel balance; Vixi books exactly this offer.");
    await card.scrollIntoViewIfNeeded();
    await snap(page, "route-picker-duffel", info, { task: R3 });
    await card.getByTestId("payment-approve").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
    await expect(card.getByTestId("payment-status-text")).toHaveText("Paid $89.00 at Mock Air");
    await expect(card.getByTestId("payment-verified")).toHaveText("Verified with Duffel");
    await expect(card.getByTestId("payment-via")).toHaveText("From your Duffel balance");
    await expect(card.getByTestId("payment-receipt")).toHaveCount(0);
    await expect(lastAnswer(page).getByTestId("assistant-text")).toContainText("from your Duffel balance", { timeout: REPLY });
    await snap(page, "duffel-paid", info, { task: R3 });
  });

  test("cancel an approved payment the merchant hasn't completed: on the card and in history", async ({ acct: { page } }, info) => {
    await ready(page);
    // captureMs 0 (mock-only): the simulated merchant never completes, so the payment stays approved.
    const hold = (purpose: string) => apiAs<{ id: string }>(page, "POST", "/v1/test/payments", {
      merchant: { name: "Slow Shop", domain: "slow.test.example" }, purpose, amountMinor: 4200, currency: "CAD", captureMs: 0,
    });
    const approveFromBanner = async () => {
      await page.reload();
      await page.getByTestId("payments-banner").getByRole("button", { name: /Review payment/ }).click({ timeout: BOOT_TIMEOUT });
      const card = page.getByRole("dialog").getByTestId("payment-card");
      await card.getByTestId("payment-approve").click();
      await expect(card).toHaveAttribute("data-status", "authorized", { timeout: REPLY });
      return card;
    };
    expect((await hold("Desk lamp")).status).toBe(201);
    const card = await approveFromBanner();
    await expect(card.getByTestId("payment-cancel")).toBeVisible();
    await snap(page, "approved-cancelable", info, { task: R3 });
    await card.getByTestId("payment-cancel").click();
    await expect(card).toHaveAttribute("data-status", "canceled");
    await expect(card.getByTestId("payment-status-text")).toContainText(/Canceled/);
    await expect(card.getByTestId("payment-cancel")).toHaveCount(0);
    await page.keyboard.press("Escape");

    const second = await hold("Desk chair");
    expect(second.status).toBe(201);
    await approveFromBanner();
    await page.keyboard.press("Escape");
    await openPayments(page);
    const row = page.locator(`[data-testid="history-row"][data-payment-id="${second.body.id}"]`);
    await expect(row).toHaveAttribute("data-status", "authorized");
    await row.getByTestId("history-cancel").click();
    await expect(row).toHaveAttribute("data-status", "canceled");
    await expect(row.getByTestId("history-cancel")).toHaveCount(0);
    // Already-ended payments offer no Cancel.
    await expect(page.locator('[data-testid="history-row"][data-status="canceled"]')).toHaveCount(2);
    await expect(page.getByTestId("history-cancel")).toHaveCount(0);
    // The API refuses a second cancel.
    expect((await apiAs<{ error: { code: string } }>(page, "POST", `/v1/payments/${second.body.id}/cancel`, {})).status).toBe(409);
  });

  test("no available route (Duffel disconnected after the proposal): clear message, Approve disabled", async ({ acct: { page } }) => {
    await ready(page);
    const offer = {
      merchant: { name: "Mock Air", domain: "air.test.example" }, purpose: "Flight YVR → SEA", amountMinor: 8900, currency: "CAD",
      routes: { merchantApi: { provider: "duffel", reference: "off_0000000000abcdef", passengers: [{ givenName: "Ada", familyName: "Lovelace", bornOn: "1990-12-10" }] } },
    };
    // Nobody could pay a Duffel-only offer without Duffel: refused at proposal (like control).
    expect((await apiAs<{ error: { code: string } }>(page, "POST", "/v1/test/payments", offer)).body.error.code).toBe("no_route");
    expect((await apiAs(page, "POST", "/v1/connections/duffel/complete", {})).status).toBe(200);
    expect((await apiAs(page, "POST", "/v1/test/payments", offer)).status).toBe(201);
    expect((await apiAs(page, "DELETE", "/v1/connections/duffel")).status).toBe(204);
    await page.reload();
    await page.getByTestId("payments-banner").getByRole("button", { name: /Review payment/ }).click({ timeout: BOOT_TIMEOUT });
    const card = page.getByRole("dialog").getByTestId("payment-card");
    await expect(card.getByTestId("payment-no-route")).toContainText("There’s no way to pay this merchant right now. Connect Duffel in Vixi AI → Connections");
    await expect(card.getByTestId("payment-routes")).toHaveCount(0);
    await expect(card.getByTestId("payment-approve")).toBeDisabled();
  });

  test("Settings → Payments: reordering the payment preference changes the preselected route", async ({ acct: { page } }, info) => {
    await ready(page);
    await nav(page, "Settings");
    await settingsSection(page, "spending");
    const list = page.getByTestId("route-preference");
    await expect(list.getByTestId("route-pref-row")).toHaveText([/^1Vixi saved card/, /^2Merchant API balance/, /^3The merchant’s own saved card on its site/]);
    await page.getByRole("button", { name: "Reorder The merchant’s own saved card on its site" }).focus();
    await page.keyboard.press("ArrowUp");
    await expect(page.getByText("Payment preference saved")).toBeVisible();
    // Focus stays on the moved item; a second press moves it to the top.
    await expect(page.getByRole("button", { name: "Reorder The merchant’s own saved card on its site" })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(list.getByTestId("route-pref-row").first()).toHaveAttribute("data-route", "merchant_account");
    await expect(page.getByRole("button", { name: "Reorder The merchant’s own saved card on its site" })).toBeFocused();
    await list.scrollIntoViewIfNeeded();
    await snap(page, "settings-route-preference", info, { task: R3 });
    await page.reload();
    await expect(page.getByTestId("route-pref-row").first()).toHaveAttribute("data-route", "merchant_account", { timeout: BOOT_TIMEOUT });
    const s = await apiAs<{ paymentRoutes: string[] }>(page, "GET", "/v1/settings");
    expect(s.body.paymentRoutes).toEqual(["merchant_account", "network_token", "merchant_api"]);

    await nav(page, "Chat");
    const card = await buy(page);
    const routes = card.getByTestId("payment-routes");
    await expect(routes.getByRole("radio").first()).toHaveAccessibleName("Your Test Coffee Co account · card on file");
    await expect(routes.getByRole("radio", { name: "Your Test Coffee Co account · card on file" })).toBeChecked();
    await expect(card.getByTestId("payment-methods")).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    await snap(page, "route-picker-after-reorder", info, { task: R3 });
    // Still switchable on the card.
    await routes.getByText(/^Card network token/).click();
    await expect(card.getByTestId("payment-methods")).toBeVisible();
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(card).toHaveAttribute("data-status", "declined");
  });

  test("a passkey removed elsewhere: approval switches to passkey setup (409), then pays", async ({ acct: { page } }) => {
    await ready(page);
    const keys = await apiAs<Array<{ id: string }>>(page, "GET", "/v1/passkeys");
    expect((await apiAs(page, "DELETE", `/v1/passkeys/${keys.body[0]!.id}`)).status).toBe(204); // UI list is now stale
    const card = await buy(page);
    await card.getByTestId("payment-approve").click();
    await expect(page.getByRole("dialog").filter({ has: page.getByTestId("passkey-dialog") })).toContainText("Add a passkey first");
    await page.getByTestId("passkey-create").click();
    await page.getByTestId("passkey-continue").click();
    await expect(card).toHaveAttribute("data-status", "succeeded", { timeout: REPLY });
  });

  test("not signed in recently but has a passkey: step-up with it (no sign-out needed)", async ({ acct: { page, email } }) => {
    await openPayments(page);
    await addPasskey(page);
    expect((await page.request.post(`${process.env.E2E_API_URL}/__mock/stale-auth`, { data: { email } })).ok()).toBe(true);
    await page.getByTestId("add-passkey").click();
    // Step-up assertion succeeded (else we'd see the sign-in-again message); the authenticator then refuses a
    // second passkey for the same account, which is the browser's job.
    const alert = page.getByRole("region", { name: "Passkeys" }).getByRole("alert");
    await expect(alert).toHaveText("This device already has a passkey for Vixi AI.");
    await expect(page.getByTestId("reauth")).toHaveCount(0);
  });

  test("adding a passkey needs a recent sign-in", async ({ acct: { page, email } }) => {
    await openPayments(page);
    const r = await page.request.post(`${process.env.E2E_API_URL}/__mock/stale-auth`, { data: { email } });
    expect(r.ok()).toBe(true);
    await page.getByTestId("add-passkey").click();
    // A password account confirms in place now (step-up, payments-page.tsx): no passkey is added until it is confirmed,
    // the account stays signed in, and signing in again stays available as a link.
    const region = page.getByRole("region", { name: "Passkeys" });
    await expect(region).toContainText("adding a passkey needs a quick check that it’s you");
    const stepUp = region.getByTestId("step-up");
    await expect(stepUp.getByTestId("step-up-password")).toBeVisible();
    await expect(stepUp.getByTestId("step-up-confirm-password")).toBeDisabled(); // nothing goes through without the password
    await page.getByTestId("reauth").click();
    await expect(page).toHaveURL(/\/signin\?next=%2Fapp%2Fpayments/);
  });
});
