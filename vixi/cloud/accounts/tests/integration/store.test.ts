import { generateKeyPairSync } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, SignJWT } from "jose";
import type { Stripe } from "stripe";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as appleNotifications } from "@/app/api/billing/apple/notifications/route";
import { POST as appleTransactions } from "@/app/api/billing/apple/transactions/route";
import { POST as checkout } from "@/app/api/billing/checkout/route";
import { POST as googlePurchases } from "@/app/api/billing/google/purchases/route";
import { POST as rtdn } from "@/app/api/billing/google/rtdn/route";
import { POST as portal } from "@/app/api/billing/portal/route";
import { GET as meStore } from "@/app/api/me/store/route";
import { getDb } from "@/db";
import { auditEvent, orgSubscription, storeSubscription, subscription } from "@/db/schema/app";
import { member, organization } from "@/db/schema/auth";
import { currentEntitlement, planForUser } from "@/lib/instances";
import { setAppleRootsForTests } from "@/lib/store/apple-jws";
import { setGoogleOidcKeysForTests } from "@/lib/store/google";
import { PlayPurchaseNotFound, setPlayApiForTests, type PlayApi, type PlaySubscription } from "@/lib/store/google-play";
import { setStripeForTests } from "@/lib/stripe/client";
import { signApple, TEST_ROOT_FINGERPRINT } from "../fixtures/apple-signer";
import { BASE, installFakes, resetDb, signUpVerified, type Browser, type Harness } from "./helpers";

const DAY = 86_400_000;

let h: Harness;
let alice: { browser: Browser; userId: string };

interface StoreState {
  apple: boolean;
  google: boolean;
  accountToken: string;
  products: { id: string; plan: string; interval: string }[];
  plan: string;
  billedBy: string;
  status: string | null;
  renews: string | null;
}

async function storeState(b: Browser): Promise<StoreState> {
  const res = await meStore(b.request("/api/me/store"));
  expect(res.status).toBe(200);
  return (await res.json()) as StoreState;
}

async function body(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(async () => {
  await resetDb();
  h = installFakes();
  alice = await signUpVerified(h, "alice@example.com");
});

afterEach(() => {
  for (const k of ["VIXI_IAP_APPLE", "VIXI_IAP_GOOGLE", "GOOGLE_PLAY_RTDN_AUDIENCE"]) delete process.env[k];
  setAppleRootsForTests(undefined);
  setPlayApiForTests(undefined);
  setGoogleOidcKeysForTests(undefined);
  setStripeForTests(undefined);
});

describe("GET /api/me/store", () => {
  it("gives a stable account token, the products, and Free with both stores off", async () => {
    const first = await storeState(alice.browser);
    expect(first).toMatchObject({ apple: false, google: false, plan: "free", billedBy: "none", status: null, renews: null });
    expect(first.accountToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.products).toEqual([
      { id: "vixi_plus_monthly", plan: "plus", interval: "month" },
      { id: "vixi_plus_yearly", plan: "plus", interval: "year" },
      { id: "vixi_pro_monthly", plan: "pro", interval: "month" },
      { id: "vixi_pro_yearly", plan: "pro", interval: "year" },
    ]);
    expect((await storeState(alice.browser)).accountToken).toBe(first.accountToken);
    const unauth = await meStore(new Request(`${BASE}/api/me/store`));
    expect(unauth.status).toBe(401);
  });
});

// ---------------------------------------------------------------- Apple

let originalSeq = 1000;

function appleTx(over: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    transactionId: `2000${originalSeq}`,
    originalTransactionId: `1000${originalSeq}`,
    bundleId: "dev.tavix.vixi",
    productId: "vixi_plus_monthly",
    type: "Auto-Renewable Subscription",
    purchaseDate: now - DAY,
    expiresDate: now + 29 * DAY,
    environment: "Sandbox",
    signedDate: now,
    ...over,
  };
}

function postTransaction(b: Browser, signedTransaction: string, headers: Record<string, string> = {}) {
  return appleTransactions(b.request("/api/billing/apple/transactions", { json: { signedTransaction }, headers }));
}

async function notification(over: { type: string; subtype?: string; uuid?: string; signedDate?: number; tx?: object; renewal?: object; bundleId?: string }) {
  const data: Record<string, unknown> = { bundleId: over.bundleId ?? "dev.tavix.vixi", environment: "Sandbox" };
  if (over.tx) data.signedTransactionInfo = await signApple(over.tx);
  if (over.renewal) data.signedRenewalInfo = await signApple(over.renewal);
  const signedPayload = await signApple({
    notificationType: over.type,
    subtype: over.subtype,
    notificationUUID: over.uuid ?? crypto.randomUUID(),
    signedDate: over.signedDate ?? Date.now(),
    version: "2.0",
    data,
  });
  return appleNotifications(new Request(`${BASE}/api/billing/apple/notifications`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signedPayload }) }));
}

describe("App Store", () => {
  beforeEach(() => {
    originalSeq++;
    process.env.VIXI_IAP_APPLE = "true";
    setAppleRootsForTests([TEST_ROOT_FINGERPRINT]);
  });

  it("answers 503 while the App Store is off", async () => {
    delete process.env.VIXI_IAP_APPLE;
    const res = await postTransaction(alice.browser, await signApple(appleTx()));
    expect(res.status).toBe(503);
    expect(await body(res)).toMatchObject({ error: "store_disabled" });
    expect((await notification({ type: "TEST" })).status).toBe(503);
  });

  it("stores a transaction carrying the user's account token and grants the plan", async () => {
    const { accountToken } = await storeState(alice.browser);
    const jws = await signApple(appleTx({ appAccountToken: accountToken }));
    const res = await postTransaction(alice.browser, jws);
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ plan: "plus" });
    const [row] = await getDb().select().from(storeSubscription).where(eq(storeSubscription.userId, alice.userId));
    expect(row).toMatchObject({ store: "apple", storeId: `1000${originalSeq}`, plan: "plus", interval: "month", status: "active", environment: "Sandbox", autoRenew: true });
    expect(h.jobs).toContainEqual({ userId: alice.userId, reason: "plan-changed" });
    expect(await getDb().select().from(auditEvent).where(eq(auditEvent.action, "billing.store_subscription"))).toHaveLength(1);
    const state = await storeState(alice.browser);
    expect(state).toMatchObject({ plan: "plus", billedBy: "apple", status: "active" });
    expect(state.renews).toBe(row?.expiresAt?.toISOString());

    // Posting it again (a restore) changes nothing.
    const jobs = h.jobs.length;
    expect((await postTransaction(alice.browser, jws)).status).toBe(200);
    expect(h.jobs.length).toBe(jobs);
    expect(await getDb().select().from(auditEvent).where(eq(auditEvent.action, "billing.store_subscription"))).toHaveLength(1);
  });

  it("refuses a purchase for another account (token or existing link)", async () => {
    const bob = await signUpVerified(h, "bob@example.com");
    const bobToken = (await storeState(bob.browser)).accountToken;
    const forBob = await signApple(appleTx({ appAccountToken: bobToken }));

    const stolen = await postTransaction(alice.browser, forBob);
    expect(stolen.status).toBe(403);
    expect(await body(stolen)).toMatchObject({ error: "purchase_belongs_to_another_account" });
    expect((await postTransaction(alice.browser, await signApple(appleTx()))).status).toBe(403);

    // Linked to Bob; a later transaction of the same subscription without a token still belongs to him.
    expect((await postTransaction(bob.browser, forBob)).status).toBe(200);
    const renewal = await signApple(appleTx({ transactionId: "renewal-1", purchaseDate: Date.now() }));
    expect((await postTransaction(alice.browser, renewal)).status).toBe(403);
    expect(await body(await postTransaction(bob.browser, renewal))).toEqual({ plan: "plus" });
    expect(await planForUser(alice.userId)).toBe("free");
  });

  it("refuses transactions that do not verify, are for another app, or are not Vixi products", async () => {
    const { accountToken } = await storeState(alice.browser);
    setAppleRootsForTests(undefined); // only Apple's real root is trusted now
    const untrusted = await postTransaction(alice.browser, await signApple(appleTx({ appAccountToken: accountToken })));
    expect(untrusted.status).toBe(400);
    expect(await body(untrusted)).toMatchObject({ error: "invalid_transaction" });
    setAppleRootsForTests([TEST_ROOT_FINGERPRINT]);

    const otherApp = await postTransaction(alice.browser, await signApple(appleTx({ appAccountToken: accountToken, bundleId: "com.example.other" })));
    expect(await body(otherApp)).toMatchObject({ error: "wrong_app" });
    const otherProduct = await postTransaction(alice.browser, await signApple(appleTx({ appAccountToken: accountToken, productId: "vixi_gems_100" })));
    expect(await body(otherProduct)).toMatchObject({ error: "unknown_product" });
    const notJson = await postTransaction(alice.browser, "not-a-jws");
    expect(notJson.status).toBe(400);
    expect(await getDb().select().from(storeSubscription)).toHaveLength(0);
  });

  it("follows server notifications: subscribe, dedupe, ordering, refund", async () => {
    const { accountToken } = await storeState(alice.browser);
    const t0 = Date.now();
    const sub = appleTx({ appAccountToken: accountToken, productId: "vixi_pro_yearly", signedDate: t0 });
    const renewal = { originalTransactionId: sub.originalTransactionId, autoRenewStatus: 1, signedDate: t0 };

    const first = await notification({ type: "SUBSCRIBED", subtype: "INITIAL_BUY", uuid: "n-1", signedDate: t0, tx: sub, renewal });
    expect(first.status).toBe(200);
    expect(await body(first)).toMatchObject({ outcome: "processed" });
    expect(await planForUser(alice.userId)).toBe("pro");

    const replay = await notification({ type: "SUBSCRIBED", uuid: "n-1", signedDate: t0, tx: sub, renewal });
    expect(await body(replay)).toMatchObject({ outcome: "duplicate" });

    // Auto-renew turned off, then a stale snapshot from before arrives late: the newer state stays.
    await notification({ type: "DID_CHANGE_RENEWAL_STATUS", uuid: "n-2", signedDate: t0 + 2000, tx: { ...sub, signedDate: t0 + 2000 }, renewal: { ...renewal, autoRenewStatus: 0, signedDate: t0 + 2000 } });
    await notification({ type: "DID_RENEW", uuid: "n-3", signedDate: t0 + 1000, tx: { ...sub, signedDate: t0 + 1000 }, renewal: { ...renewal, signedDate: t0 + 1000 } });
    const [row] = await getDb().select().from(storeSubscription).where(eq(storeSubscription.storeId, sub.originalTransactionId));
    expect(row).toMatchObject({ status: "active", autoRenew: false });
    expect((await currentEntitlement(alice.userId)).renews).toBeNull();

    // Refunded: back to Free, and a later replay of the old state does not revive it.
    await notification({ type: "REFUND", uuid: "n-4", signedDate: t0 + 3000, tx: { ...sub, revocationDate: t0 + 3000, signedDate: t0 + 3000 }, renewal: { ...renewal, signedDate: t0 + 3000 } });
    expect(await planForUser(alice.userId)).toBe("free");
    await notification({ type: "DID_RENEW", uuid: "n-5", signedDate: t0 + 4000, tx: { ...sub, signedDate: t0 + 4000 }, renewal: { ...renewal, signedDate: t0 + 4000 } });
    expect(await planForUser(alice.userId)).toBe("free");
    expect(h.jobs.filter((j) => j.userId === alice.userId && j.reason === "plan-changed").length).toBeGreaterThanOrEqual(2);
    const audits = await getDb().select().from(auditEvent).where(and(eq(auditEvent.userId, alice.userId), eq(auditEvent.action, "billing.store_subscription")));
    expect(audits.map((a) => a.data.to)).toEqual(expect.arrayContaining(["active", "revoked"]));
  });

  it("expires: a lapsed subscription in grace keeps the plan, then ends", async () => {
    const { accountToken } = await storeState(alice.browser);
    const t0 = Date.now();
    const lapsed = appleTx({ appAccountToken: accountToken, expiresDate: t0 - 1000, signedDate: t0 });
    const renewal = { originalTransactionId: lapsed.originalTransactionId, autoRenewStatus: 1, gracePeriodExpiresDate: t0 + 3 * DAY, signedDate: t0 };
    await notification({ type: "DID_FAIL_TO_RENEW", subtype: "GRACE_PERIOD", uuid: "g-1", signedDate: t0, tx: lapsed, renewal });
    expect(await currentEntitlement(alice.userId)).toMatchObject({ plan: "plus", status: "past_due", renews: null });

    await notification({ type: "EXPIRED", subtype: "BILLING_RETRY", uuid: "g-2", signedDate: t0 + 1000, tx: { ...lapsed, signedDate: t0 + 1000 }, renewal: { ...renewal, gracePeriodExpiresDate: undefined, autoRenewStatus: 0, signedDate: t0 + 1000 } });
    expect(await planForUser(alice.userId)).toBe("free");
  });

  it("never lets a store plan outlive expires_at, even without a notification", async () => {
    const { accountToken } = await storeState(alice.browser);
    await postTransaction(alice.browser, await signApple(appleTx({ appAccountToken: accountToken })));
    expect(await planForUser(alice.userId)).toBe("plus");
    await getDb().update(storeSubscription).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(storeSubscription.userId, alice.userId));
    expect(await planForUser(alice.userId)).toBe("free");
  });

  it("acknowledges TEST notifications, notifications for unknown accounts, and refuses forgeries", async () => {
    expect(await body(await notification({ type: "TEST" }))).toMatchObject({ outcome: "test" });
    const orphan = await notification({ type: "SUBSCRIBED", tx: appleTx({ appAccountToken: crypto.randomUUID() }) });
    expect(orphan.status).toBe(200);
    expect(await getDb().select().from(storeSubscription)).toHaveLength(0);
    expect(await body(await notification({ type: "SUBSCRIBED", bundleId: "com.example.other", tx: appleTx() }))).toMatchObject({ outcome: "ignored" });

    setAppleRootsForTests(undefined);
    expect((await notification({ type: "TEST" })).status).toBe(400);
  });
});

// ---------------------------------------------------------------- Google Play

class FakePlay implements PlayApi {
  readonly subs = new Map<string, PlaySubscription>();
  readonly acks: string[] = [];
  async getSubscription(pkg: string, token: string): Promise<PlaySubscription> {
    if (pkg !== "dev.tavix.vixi") throw new Error(`unexpected package ${pkg}`);
    const s = this.subs.get(token);
    if (!s) throw new PlayPurchaseNotFound("404");
    return structuredClone(s);
  }
  async acknowledge(_pkg: string, productId: string, token: string): Promise<void> {
    this.acks.push(`${productId}:${token}`);
    const s = this.subs.get(token);
    if (s) s.acknowledgementState = "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
  }
}

function playSub(accountToken: string | undefined, over: Partial<PlaySubscription> = {}, productId = "vixi_plus_monthly"): PlaySubscription {
  return {
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
    startTime: PLAY_START,
    latestOrderId: "GPA.1234-5678",
    acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
    externalAccountIdentifiers: accountToken ? { obfuscatedExternalAccountId: accountToken } : {},
    lineItems: [{ productId, expiryTime: new Date(Date.now() + 30 * DAY).toISOString(), autoRenewingPlan: { autoRenewEnabled: true } }],
    ...over,
  };
}

const PLAY_START = new Date(Date.now() - DAY).toISOString();
const AUDIENCE = "https://app.vixi.test/api/billing/google/rtdn";
const oidc = generateKeyPairSync("rsa", { modulusLength: 2048 });

async function pushToken(aud = AUDIENCE): Promise<string> {
  return new SignJWT({ email: "pubsub@vixi.iam.gserviceaccount.com", email_verified: true })
    .setProtectedHeader({ alg: "RS256", kid: "g1" })
    .setIssuer("https://accounts.google.com")
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(oidc.privateKey);
}

async function push(notificationBody: object, messageId: string, aud = AUDIENCE) {
  const payload = { message: { data: Buffer.from(JSON.stringify(notificationBody)).toString("base64"), messageId, publishTime: new Date().toISOString() }, subscription: "projects/p/subscriptions/s" };
  return rtdn(new Request(`${BASE}/api/billing/google/rtdn`, { method: "POST", headers: { authorization: `Bearer ${await pushToken(aud)}`, "content-type": "application/json" }, body: JSON.stringify(payload) }));
}

const subNote = (purchaseToken: string, notificationType = 2) => ({ version: "1.0", packageName: "dev.tavix.vixi", eventTimeMillis: String(Date.now()), subscriptionNotification: { version: "1.0", notificationType, purchaseToken, subscriptionId: "vixi_plus_monthly" } });

function postPurchase(b: Browser, productId: string, purchaseToken: string) {
  return googlePurchases(b.request("/api/billing/google/purchases", { json: { productId, purchaseToken } }));
}

describe("Google Play", () => {
  let play: FakePlay;
  beforeEach(async () => {
    process.env.VIXI_IAP_GOOGLE = "true";
    process.env.GOOGLE_PLAY_RTDN_AUDIENCE = AUDIENCE;
    play = new FakePlay();
    setPlayApiForTests(play);
    setGoogleOidcKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(oidc.publicKey)), kid: "g1", alg: "RS256" }] }));
  });

  it("answers 503 while Google Play is off", async () => {
    delete process.env.VIXI_IAP_GOOGLE;
    expect((await postPurchase(alice.browser, "vixi_plus_monthly", "tok")).status).toBe(503);
    expect((await push(subNote("tok"), "m0")).status).toBe(503);
  });

  it("verifies a purchase with the Play API, stores it and acknowledges it once", async () => {
    const { accountToken } = await storeState(alice.browser);
    play.subs.set("tok-1", playSub(accountToken));
    const res = await postPurchase(alice.browser, "vixi_plus_monthly", "tok-1");
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({ plan: "plus" });
    expect(play.acks).toEqual(["vixi_plus_monthly:tok-1"]);
    expect(await storeState(alice.browser)).toMatchObject({ plan: "plus", billedBy: "google", status: "active" });
    expect(h.jobs).toContainEqual({ userId: alice.userId, reason: "plan-changed" });

    await postPurchase(alice.browser, "vixi_plus_monthly", "tok-1");
    expect(play.acks).toHaveLength(1);
  });

  it("refuses purchases for another account, the wrong product, or unknown tokens", async () => {
    const bob = await signUpVerified(h, "bob@example.com");
    const bobToken = (await storeState(bob.browser)).accountToken;
    play.subs.set("tok-bob", playSub(bobToken));
    const stolen = await postPurchase(alice.browser, "vixi_plus_monthly", "tok-bob");
    expect(stolen.status).toBe(403);
    expect(await body(stolen)).toMatchObject({ error: "purchase_belongs_to_another_account" });
    expect(play.acks).toHaveLength(0);

    const { accountToken } = await storeState(alice.browser);
    play.subs.set("tok-a", playSub(accountToken));
    expect(await body(await postPurchase(alice.browser, "vixi_pro_monthly", "tok-a"))).toMatchObject({ error: "product_mismatch" });
    expect(await body(await postPurchase(alice.browser, "vixi_gems", "tok-a"))).toMatchObject({ error: "unknown_product" });
    expect(await body(await postPurchase(alice.browser, "vixi_plus_monthly", "nope"))).toMatchObject({ error: "invalid_purchase" });
  });

  it("supersedes the old purchase token on an upgrade (linkedPurchaseToken)", async () => {
    const { accountToken } = await storeState(alice.browser);
    play.subs.set("tok-old", playSub(accountToken));
    await postPurchase(alice.browser, "vixi_plus_monthly", "tok-old");
    play.subs.set("tok-old", playSub(accountToken, { subscriptionState: "SUBSCRIPTION_STATE_EXPIRED", acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" }));
    play.subs.set("tok-new", playSub(accountToken, { linkedPurchaseToken: "tok-old" }, "vixi_pro_monthly"));
    expect(await body(await postPurchase(alice.browser, "vixi_pro_monthly", "tok-new"))).toEqual({ plan: "pro" });
    const rows = await getDb().select().from(storeSubscription).where(eq(storeSubscription.userId, alice.userId));
    expect(rows.find((r) => r.storeId === "tok-old")).toMatchObject({ status: "replaced", supersededBy: "tok-new" });
    expect(rows.find((r) => r.storeId === "tok-new")).toMatchObject({ status: "active", plan: "pro" });

    // A late RTDN for the old token re-reads it but never brings the replaced row back.
    await push(subNote("tok-old"), "m-old");
    expect((await getDb().select().from(storeSubscription).where(eq(storeSubscription.storeId, "tok-old")))[0]?.status).toBe("replaced");
  });

  it("follows RTDN: authenticates the push, re-reads Play, dedupes, handles test and voided notices", async () => {
    const { accountToken } = await storeState(alice.browser);
    play.subs.set("tok-r", playSub(accountToken));

    const unauth = await rtdn(new Request(`${BASE}/api/billing/google/rtdn`, { method: "POST", body: "{}" }));
    expect(unauth.status).toBe(401);
    expect((await push(subNote("tok-r"), "m-aud", "https://elsewhere.test")).status).toBe(401);

    // Purchased in the app but never posted: the RTDN links it by the account token and acknowledges.
    expect(await body(await push(subNote("tok-r", 4), "m-1"))).toMatchObject({ outcome: "processed" });
    expect(await planForUser(alice.userId)).toBe("plus");
    expect(play.acks).toEqual(["vixi_plus_monthly:tok-r"]);
    expect(await body(await push(subNote("tok-r", 4), "m-1"))).toMatchObject({ outcome: "duplicate" });

    // Cancelled: still entitled until expiry, no longer renewing.
    play.subs.set("tok-r", playSub(accountToken, { subscriptionState: "SUBSCRIPTION_STATE_CANCELED", acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" }));
    await push(subNote("tok-r", 3), "m-2");
    expect(await currentEntitlement(alice.userId)).toMatchObject({ plan: "plus", billedBy: "google", renews: null });

    // On hold (payment failed after grace): not entitled.
    play.subs.set("tok-r", playSub(accountToken, { subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD", acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" }));
    await push(subNote("tok-r", 5), "m-3");
    expect(await planForUser(alice.userId)).toBe("free");

    expect(await body(await push({ version: "1.0", packageName: "dev.tavix.vixi", testNotification: { version: "1.0" } }, "m-test"))).toMatchObject({ outcome: "test" });
    expect(await body(await push({ ...subNote("tok-r"), packageName: "com.example.other" }, "m-other"))).toMatchObject({ outcome: "ignored" });

    // Voided (refund / chargeback) revokes it for good.
    play.subs.set("tok-v", playSub(accountToken, {}, "vixi_pro_yearly"));
    await push(subNote("tok-v", 4), "m-4");
    expect(await planForUser(alice.userId)).toBe("pro");
    await push({ version: "1.0", packageName: "dev.tavix.vixi", voidedPurchaseNotification: { purchaseToken: "tok-v", orderId: "GPA.9", productType: 1, refundType: 1 } }, "m-5");
    expect(await planForUser(alice.userId)).toBe("free");
    await push(subNote("tok-v", 2), "m-6");
    expect(await planForUser(alice.userId)).toBe("free");
  });

  it("does not acknowledge a purchase nobody can be found for", async () => {
    play.subs.set("tok-x", playSub(crypto.randomUUID()));
    expect((await push(subNote("tok-x", 4), "m-x")).status).toBe(200);
    expect(play.acks).toHaveLength(0);
    expect(await getDb().select().from(storeSubscription)).toHaveLength(0);
  });

  it("asks Pub/Sub to retry when the Play API fails", async () => {
    const { accountToken } = await storeState(alice.browser);
    play.subs.set("tok-f", playSub(accountToken));
    setPlayApiForTests({ getSubscription: async () => Promise.reject(new Error("Play API 503")), acknowledge: async () => undefined });
    expect((await push(subNote("tok-f"), "m-f")).status).toBe(500);
    setPlayApiForTests(play);
    expect(await body(await push(subNote("tok-f"), "m-f"))).toMatchObject({ outcome: "processed" });
  });
});

// ---------------------------------------------------------------- entitlement across sources and store rules

async function stripeSub(userId: string, plan: "plus" | "pro") {
  await getDb().insert(subscription).values({ id: `sub_${plan}`, userId, stripeCustomerId: "cus_1", plan, interval: "month", status: "active", priceId: `price_${plan}`, currentPeriodEnd: new Date(Date.now() + 10 * DAY) });
}

async function storeSub(userId: string, store: "apple" | "google", plan: "plus" | "pro", over: Partial<typeof storeSubscription.$inferInsert> = {}) {
  await getDb().insert(storeSubscription).values({ store, storeId: `${store}-${plan}`, userId, productId: `vixi_${plan}_monthly`, plan, interval: "month", status: "active", expiresAt: new Date(Date.now() + 5 * DAY), autoRenew: true, environment: "Production", ...over });
}

describe("entitlement across Stripe and the stores", () => {
  it("takes the highest entitled plan and reports who bills it", async () => {
    await stripeSub(alice.userId, "plus");
    await storeSub(alice.userId, "apple", "pro");
    expect(await currentEntitlement(alice.userId)).toMatchObject({ plan: "pro", billedBy: "apple", status: "active" });
    await getDb().update(storeSubscription).set({ status: "expired" });
    expect(await currentEntitlement(alice.userId)).toMatchObject({ plan: "plus", billedBy: "stripe" });
    await storeSub(alice.userId, "google", "plus", { status: "past_due" });
    expect((await currentEntitlement(alice.userId)).plan).toBe("plus");
  });

  it("puts an organization's Team plan above the user's own, and the app offers nothing", async () => {
    await storeSub(alice.userId, "apple", "plus");
    await getDb().insert(organization).values({ id: "org_1", name: "Acme", slug: "acme", createdAt: new Date() });
    await getDb().insert(member).values({ id: "mem_1", organizationId: "org_1", userId: alice.userId, role: "member", createdAt: new Date() });
    await getDb().insert(orgSubscription).values({
      id: "sub_team", orgId: "org_1", stripeCustomerId: "cus_org", itemId: "si_1", interval: "month",
      status: "active", priceId: "price_team", seats: 1,
    });
    expect(await planForUser(alice.userId)).toBe("team");
    // The user's own (store) plan is still theirs to manage.
    expect(await currentEntitlement(alice.userId)).toMatchObject({ plan: "plus", billedBy: "apple" });
    expect(await storeState(alice.browser)).toMatchObject({ plan: "team", billedBy: "team", renews: null });
    // Store products are the personal plans only.
    expect((await storeState(alice.browser)).products.map((p) => p.plan)).not.toContain("team");
  });

  it("refuses Stripe checkout while a store plan is live", async () => {
    setStripeForTests({} as Stripe);
    await storeSub(alice.userId, "google", "plus");
    const res = await checkout(alice.browser.request("/api/billing/checkout", { json: { plan: "pro", interval: "month" } }));
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({ error: "already_subscribed", message: expect.stringContaining("Google Play") });
  });

  it("refuses checkout and the portal from inside the apps", async () => {
    setStripeForTests({} as Stripe);
    const viaUa = await checkout(alice.browser.request("/api/billing/checkout", { json: { plan: "pro", interval: "month" }, headers: { "user-agent": "Mozilla/5.0 VixiApp/1.0" } }));
    expect(viaUa.status).toBe(403);
    expect(await body(viaUa)).toMatchObject({ error: "in_app" });
    const req = alice.browser.request("/api/billing/portal", { method: "POST" });
    req.headers.set("cookie", `${req.headers.get("cookie")}; vixi_client=app`);
    expect((await portal(req)).status).toBe(403);
  });
});
