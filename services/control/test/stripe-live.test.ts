// Real Stripe test-mode check of the StripeProcessor adapter (skipped without STRIPE_TEST_SECRET_KEY).
// Uses Stripe's test PaymentMethod tokens (pm_card_*), never card numbers.
//   STRIPE_TEST_SECRET_KEY="$(security find-generic-password -s hermes-agent -a STRIPE_TEST_SECRET_KEY -w)" npx vitest run test/stripe-live.test.ts
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { beforeAll, describe, expect, it } from "vitest";
import { ProcessorError, StripeProcessor } from "../src/services/processor";

const key = process.env.STRIPE_TEST_SECRET_KEY;
const live = describe.skipIf(!key || !key.startsWith("sk_test_"));

live("StripeProcessor against Stripe test mode", () => {
  // Built lazily: describe bodies run during collection even when the suite is skipped.
  let p: StripeProcessor; let s: Stripe;
  beforeAll(() => { p = new StripeProcessor(key!, null, null); s = new Stripe(key!); });
  const save = async (customer: string, token: string) => {
    const si = await s.setupIntents.create({ customer, payment_method: token, confirm: true, usage: "on_session", allowed_payment_method_types: ["card"] });
    expect(si.status).toBe("succeeded");
    return p.retrieveSetupIntent(si.id);
  };

  it("customer → saved card → manual-capture authorization → partial capture → refund", async () => {
    const userId = randomUUID();
    const who = { id: userId, email: `e2e+${userId.slice(0, 8)}@example.com`, name: "Hermes E2E" };
    const cust = await p.createCustomer(who);
    expect(await p.createCustomer(who)).toBe(cust); // idempotent retry
    const setup = await p.createSetupIntent(cust, userId, "mobile");
    expect(setup.clientSecret).toMatch(/^seti_.+_secret_/);
    expect(setup.ephemeralKey).toMatch(/^ek_test_/);
    const si = await save(cust, "pm_card_visa");
    const m = await p.retrieveMethod(si.methodId!);
    expect(m).toMatchObject({ customerId: cust, brand: "visa", last4: "4242" });
    expect(m.fingerprint).toBeTruthy();

    const paymentId = randomUUID();
    const create = { customerId: cust, methodId: m.id, amountMinor: 1250, currency: "CAD", description: "Hermes test", statementSuffix: "HERMES", metadata: { payment_id: paymentId, user_id: userId }, idempotencyKey: `pay:${paymentId}:authorize` };
    const pi = await p.createIntent(create);
    expect(pi).toMatchObject({ status: "requires_capture", amountMinor: 1250, currency: "CAD", amountCapturableMinor: 1250, customerId: cust, methodId: m.id });
    expect((await p.createIntent(create)).id).toBe(pi.id); // idempotency key
    await expect(p.capture(pi.id, 1251, `pay:${paymentId}:capture-over`)).rejects.toBeInstanceOf(ProcessorError);
    const cap = await p.capture(pi.id, 1100, `pay:${paymentId}:capture`);
    expect(cap).toMatchObject({ status: "succeeded", amountReceivedMinor: 1100 });
    expect(cap.receiptUrl).toMatch(/^https:\/\/pay\.stripe\.com\/receipts\//);
    const rf = await p.refund(pi.id, 100, `pay:${paymentId}:refund:0:100`, { payment_id: paymentId });
    expect(rf).toMatchObject({ amountMinor: 100, status: "succeeded" });
    const after = await p.retrieveIntent(pi.id);
    expect(after.amountRefundedMinor).toBe(100);
    expect(after.refunds.map((r) => r.id)).toContain(rf.id);
    await p.detachMethod(m.id);
    expect((await p.retrieveMethod(m.id)).customerId).toBeNull();
  }, 60_000);

  it("3-D Secure card → requires_action with a client secret; cancel releases it", async () => {
    const userId = randomUUID();
    const cust = await p.createCustomer({ id: userId, email: `e2e+${userId.slice(0, 8)}@example.com`, name: "Hermes E2E" });
    const si = await save(cust, "pm_card_visa");
    const tds = await s.paymentMethods.attach("pm_card_authenticationRequired", { customer: cust });
    void si;
    const id = randomUUID();
    const pi = await p.createIntent({ customerId: cust, methodId: tds.id, amountMinor: 500, currency: "USD", description: "3ds", statementSuffix: null, metadata: { payment_id: id }, idempotencyKey: `pay:${id}:authorize` });
    expect(pi.status).toBe("requires_action");
    expect(pi.clientSecret).toMatch(/^pi_.+_secret_/);
    expect((await p.cancel(pi.id, `pay:${id}:cancel`)).status).toBe("canceled");
  }, 60_000);

  it("declined card → ProcessorError(card) carrying the failed intent, with a cardholder-safe message", async () => {
    const userId = randomUUID();
    const cust = await p.createCustomer({ id: userId, email: `e2e+${userId.slice(0, 8)}@example.com`, name: "Hermes E2E" });
    const pm = await s.paymentMethods.attach("pm_card_chargeCustomerFail", { customer: cust });
    const id = randomUUID();
    const err = await p.createIntent({ customerId: cust, methodId: pm.id, amountMinor: 700, currency: "CAD", description: "decline", statementSuffix: null, metadata: { payment_id: id }, idempotencyKey: `pay:${id}:authorize` }).catch((e) => e);
    expect(err).toBeInstanceOf(ProcessorError);
    expect(err.kind).toBe("card");
    expect(err.message).toMatch(/declined/i);
    expect(err.intent?.status).toBe("requires_payment_method");
  }, 60_000);

  // network_token route: Shared Payment Tokens (agentic commerce preview). Our own seller profile is live-only, so the
  // test-mode seller profile below is used; redeeming as the seller isn't possible in test mode (covered by signed
  // webhook events + the fake ACP seller in the instance tests).
  const TEST_SELLER = "profile_test_61TU90nIeGjU7NNVXA6TU90m7ISQWsBxpcx9lASWWXTk";
  it("Shared Payment Token: issue (idempotent) → retrieve → revoke; bad seller rejected; short limit expires", async () => {
    const userId = randomUUID();
    const cust = await p.createCustomer({ id: userId, email: `e2e+${userId.slice(0, 8)}@example.com`, name: "Hermes E2E" });
    const si = await save(cust, "pm_card_visa");
    const id = randomUUID();
    const exp = Math.floor(Date.now() / 1000) + 15 * 60;
    const issue = { customerId: cust, methodId: si.methodId!, sellerProfile: TEST_SELLER, amountMinor: 1250, currency: "CAD", expiresAt: exp, idempotencyKey: `pay:${id}:spt` };
    const t1 = await p.issueToken(issue);
    expect(t1).toMatchObject({ status: "active", hashedValue: null, amountCapturedMinor: 0, maxAmountMinor: 1250, currency: "CAD", expiresAt: exp, sellerProfile: TEST_SELLER, methodId: si.methodId, customerId: cust, deactivatedReason: null });
    expect(t1.id).toMatch(/^spt_/);
    expect((await p.issueToken(issue)).id).toBe(t1.id); // idempotency key
    expect(await p.retrieveToken(t1.id)).toMatchObject({ id: t1.id, status: "active" });
    const rv = await p.revokeToken(t1.id);
    expect(rv).toMatchObject({ status: "deactivated", deactivatedReason: "revoked" });
    expect(await p.revokeToken(t1.id)).toMatchObject({ status: "deactivated", deactivatedReason: "revoked" }); // idempotent retry

    const bad = await p.issueToken({ ...issue, sellerProfile: "profile_test_doesnotexist000", idempotencyKey: `pay:${randomUUID()}:spt` }).catch((e) => e);
    expect(bad).toBeInstanceOf(ProcessorError);
    expect(bad.message).toMatch(/network profile/);

    const short = await p.issueToken({ ...issue, expiresAt: Math.floor(Date.now() / 1000) + 5, idempotencyKey: `pay:${randomUUID()}:spt` });
    expect(short.status).toBe("active");
    let after = await p.retrieveToken(short.id);
    for (let i = 0; i < 12 && after.status !== "deactivated"; i++) { await new Promise((r) => setTimeout(r, 5_000)); after = await p.retrieveToken(short.id); }
    expect(after).toMatchObject({ status: "deactivated", deactivatedReason: "expired", amountCapturedMinor: 0 });
  }, 120_000);

  it("webhook signature verification uses Stripe's scheme", () => {
    const secret = "whsec_" + "a".repeat(32);
    const wp = new StripeProcessor(key!, null, secret);
    const body = JSON.stringify({ id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: "pi_1", object: "payment_intent", metadata: { payment_id: "x" } } } });
    const ev = wp.parseWebhook(Buffer.from(body), StripeProcessor.signPayload(body, secret));
    expect(ev).toMatchObject({ id: "evt_1", type: "payment_intent.succeeded", objectId: "pi_1", metadata: { payment_id: "x" } });
    expect(() => wp.parseWebhook(Buffer.from(body), StripeProcessor.signPayload(body, "whsec_other"))).toThrow();
  });
});
