// Pages lane, Money group: Payments page, Plan & billing, Settings → Usage.
// UI_OUT=<dir> node apps/website/ui-check/pages1.mjs desk|phone light|dark money [payments,billing,paid,usage]
// Signs up by itself (signedOut) so a chat screen that is mid-rebuild in another lane cannot block these pages.
export const signedOut = true;
export async function run({ page, context, shot, step, go, API, BASE, email, password }) {
  await page.goto(BASE + "/signup");
  await page.waitForTimeout(1200);
  await page.getByLabel("Name").fill("Test User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create my Vixi" }).click();
  await page.waitForTimeout(6000);
  const click = async (testid, wait = 500) => { await page.getByTestId(testid).first().click(); await page.waitForTimeout(wait); };
  const full = (name) => shot(name, { fullPage: true });
  const top = () => page.evaluate(() => document.querySelector(".pg-scroll")?.scrollTo(0, 0));
  const into = async (sel) => { await page.locator(sel).first().scrollIntoViewIfNeeded(); await page.waitForTimeout(300); };
  const seedPayment = (b = {}) => fetch(`${API}/v1/test/payments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userEmail: email, ...b }) }).then((r) => r.status);

  await step("payments", async () => {
    await go("/app/payments");
    await shot("m10-payments-empty");
    await into("#history"); await shot("m11-payments-empty-lower");
    await top();
    // Add a card: the dialog, then the saved card.
    await click("add-method-button", 600); await shot("m12-add-card-dialog");
    const visa = page.getByTestId("test-card-visa").first();
    if (await visa.count()) { await visa.click(); await page.waitForTimeout(1200); }
    await page.keyboard.press("Escape").catch(() => {}); await page.waitForTimeout(400);
    // A second card, so "Set default" shows.
    await click("add-method-button", 600);
    const tds = page.getByTestId("test-card-visa_3ds").first();
    if (await tds.count()) { await tds.click(); await page.waitForTimeout(1200); }
    await page.keyboard.press("Escape").catch(() => {}); await page.waitForTimeout(400);
    // A passkey through a virtual authenticator (fails on an IP host: then the error state is what we see).
    try {
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    } catch (e) { console.log("no virtual authenticator", String(e).split("\n")[0]); }
    await click("add-passkey", 1500);
    await top(); await shot("m13-payments-cards");
    // Waiting payments + one declined, so "Waiting for you" and History both have rows.
    console.log("seed", await seedPayment(), await seedPayment({ merchant: { name: "Lisbon Rail", domain: "rail.example" }, purpose: "Two tickets to Sintra", amountMinor: 3200 }));
    await go("/app/payments");
    const dec = page.getByTestId("waiting-decline").first();
    if (await dec.count()) { await dec.click(); await page.waitForTimeout(900); }
    await top(); await shot("m14-payments-waiting");
    await full("m15-payments-full");
    await into("#history"); await shot("m16-payments-history");
    // Remove-card confirmation.
    await into("#methods");
    await page.locator('[data-testid="method-row"] button').last().click(); await page.waitForTimeout(500); await shot("m17-remove-card-dialog");
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    // "Change limits" opens Settings → Spending limits.
    await click("caps-change-link", 1200); await shot("m18-change-limits");
  });

  await step("billing", async () => {
    await go("/app/billing");
    await shot("m20-billing-monthly"); await full("m21-billing-full");
    await click("interval-year", 500); await into("#plans"); await shot("m22-billing-yearly");
    await click("interval-month", 400);
    // Upgrade: checkout with no card, then with a card picked.
    await click("choose-plus", 700); await shot("m23-checkout");
    const visa = page.getByTestId("test-card-visa").first();
    if (await visa.count()) { await visa.click(); await page.waitForTimeout(1300); }
    await shot("m24-checkout-card");
  });

  await step("paid", async () => {
    await go("/app/billing");
    await click("choose-pro", 700);
    const visa = page.getByTestId("test-card-visa").first();
    if (await visa.count()) { await visa.click(); await page.waitForTimeout(1300); }
    await click("start-trial", 2500);
    await top(); await shot("m30-billing-trial"); await full("m31-billing-trial-full");
    await into("#invoices"); await shot("m32-invoices");
    await top();
    await click("change-card", 700); await shot("m33-change-card"); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    await click("choose-plus", 600); await shot("m34-change-plan"); await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    await top(); await click("cancel-plan", 600); await shot("m35-cancel-plan");
    await click("confirm-cancel", 1500); await top(); await shot("m36-billing-ends");
  });

  await step("usage", async () => {
    // The mock has no /v1/usage/plan: answer it here so the allowance card (percent left, reset) can be looked at.
    await page.route("**/v1/usage/plan", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      plan: "free", planName: "Free", scope: "plan", window: "day", limitUsd: 1, usedUsd: 0.28, fraction: 0.28, reached: false,
      resetsAt: new Date(Date.now() + 200 * 60_000).toISOString(), upgradeTo: "plus", policy: "", message: null,
    }) }));
    await go("/app/settings#usage", 2200);
    await shot("m40-usage"); await full("m41-usage-full");
    const tog = page.getByTestId("usage-detail-toggle");
    if (await tog.count()) { await tog.scrollIntoViewIfNeeded(); await tog.click(); await page.waitForTimeout(900); await shot("m42-usage-detail"); }
    await page.unroute("**/v1/usage/plan");
  });
}
