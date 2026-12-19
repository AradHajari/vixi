import { generateKeyPairSync } from "node:crypto";
import { createLocalJWKSet, exportJWK, SignJWT } from "jose";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { proxy } from "@/proxy";
import { isInApp } from "@/lib/in-app";
import { appleState, type AppleTransaction } from "@/lib/store/apple";
import { APPLE_ROOT_CA_G3_SHA256, setAppleRootsForTests, StoreVerificationError, verifyAppleJws } from "@/lib/store/apple-jws";
import { googleState, setGoogleOidcKeysForTests, verifyPushToken } from "@/lib/store/google";
import { GooglePlayClient, PlayPurchaseNotFound, type PlaySubscription } from "@/lib/store/google-play";
import { isStale, productFromId, STORE_PRODUCTS, type StoreSnapshot, type StoreSubscriptionRow } from "@/lib/store/subscriptions";
import { signApple, TEST_CHAIN, TEST_ROOT_FINGERPRINT } from "../fixtures/apple-signer";

const NOW = new Date();
const DAY = 86_400_000;

describe("App Store JWS verification", () => {
  beforeEach(() => setAppleRootsForTests([TEST_ROOT_FINGERPRINT]));
  afterEach(() => setAppleRootsForTests(undefined));

  const payload = { hello: "world", signedDate: NOW.getTime() };

  it("accepts a payload signed by a leaf chained to the trusted root", async () => {
    expect(await verifyAppleJws(await signApple(payload))).toEqual(payload);
  });

  it("pins Apple Root CA - G3 by default, so another root is refused", async () => {
    setAppleRootsForTests(undefined);
    expect(APPLE_ROOT_CA_G3_SHA256).toBe("63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79");
    await expect(verifyAppleJws(await signApple(payload))).rejects.toThrow(/Apple's root/);
  });

  it("refuses chains that do not link leaf → intermediate → root", async () => {
    const { leaf, intermediate, root } = TEST_CHAIN;
    await expect(verifyAppleJws(await signApple(payload, { x5c: [leaf, root, root] }))).rejects.toThrow(StoreVerificationError);
    await expect(verifyAppleJws(await signApple(payload, { x5c: [intermediate, intermediate, root] }))).rejects.toThrow(StoreVerificationError);
    await expect(verifyAppleJws(await signApple(payload, { x5c: [leaf, intermediate] }))).rejects.toThrow(/three-certificate/);
  });

  it("refuses a leaf without Apple's marker OID", async () => {
    const { leafNoOid, intermediate, root } = TEST_CHAIN;
    const jws = await signApple(payload, { key: "leaf-no-oid", x5c: [leafNoOid, intermediate, root] });
    await expect(verifyAppleJws(jws)).rejects.toThrow(/leaf lacks/);
  });

  it("refuses a signature by a key other than the leaf's", async () => {
    const jws = await signApple(payload, { key: "leaf-no-oid" });
    await expect(verifyAppleJws(jws)).rejects.toThrow(/signature/);
  });

  it("refuses a tampered payload", async () => {
    const [h, , s] = (await signApple(payload)).split(".");
    const forged = Buffer.from(JSON.stringify({ ...payload, hello: "mallory" })).toString("base64url");
    await expect(verifyAppleJws(`${h}.${forged}.${s}`)).rejects.toThrow(/signature/);
  });

  it("refuses payloads signed outside the certificates' validity", async () => {
    const jws = await signApple({ hello: "old", signedDate: Date.parse("2001-01-01T00:00:00Z") });
    await expect(verifyAppleJws(jws)).rejects.toThrow(/not valid/);
  });

  it("refuses things that are not a JWS", async () => {
    await expect(verifyAppleJws("nope")).rejects.toThrow(StoreVerificationError);
    await expect(verifyAppleJws("a.b.c")).rejects.toThrow(StoreVerificationError);
  });
});

const tx = (over: Partial<AppleTransaction> = {}): AppleTransaction => ({
  transactionId: "2000000001",
  originalTransactionId: "1000000001",
  bundleId: "dev.tavix.vixi",
  productId: "vixi_plus_monthly",
  purchaseDate: NOW.getTime() - DAY,
  expiresDate: NOW.getTime() + 29 * DAY,
  environment: "Production",
  signedDate: NOW.getTime(),
  ...over,
});
const renewal = (over: object = {}) => ({ originalTransactionId: "1000000001", autoRenewStatus: 1, signedDate: NOW.getTime(), ...over });
const sub = (state: string, over: Partial<NonNullable<PlaySubscription["lineItems"]>[number]> = {}): PlaySubscription => ({
  subscriptionState: state,
  lineItems: [{ productId: "vixi_pro_yearly", expiryTime: new Date(NOW.getTime() + 10 * DAY).toISOString(), autoRenewingPlan: { autoRenewEnabled: true }, ...over }],
});
const row = (over: Partial<StoreSubscriptionRow>): StoreSubscriptionRow =>
  ({ status: "active", purchasedAt: new Date(1000), stateAt: 500, ...over }) as StoreSubscriptionRow;
const snap = (over: Partial<StoreSnapshot>): StoreSnapshot => ({ status: "active", purchasedAt: new Date(1000), stateAt: 500, ...over }) as StoreSnapshot;
const h = (init: Record<string, string>) => new Headers(init);

describe("App Store state", () => {
  it("is active (or trialing on a free introductory offer) until expiresDate", () => {
    expect(appleState(tx(), renewal(), NOW)).toEqual({ status: "active", expiresAt: new Date(NOW.getTime() + 29 * DAY), autoRenew: true });
    expect(appleState(tx({ offerType: 1, offerDiscountType: "FREE_TRIAL" }), renewal(), NOW).status).toBe("trialing");
    expect(appleState(tx({ offerType: 1, offerDiscountType: "PAY_AS_YOU_GO" }), renewal(), NOW).status).toBe("active");
    expect(appleState(tx(), renewal({ autoRenewStatus: 0 }), NOW).autoRenew).toBe(false);
  });

  it("is revoked once Apple refunds or revokes it", () => {
    const s = appleState(tx({ revocationDate: NOW.getTime() - 1000 }), renewal(), NOW);
    expect(s).toMatchObject({ status: "revoked", autoRenew: false });
  });

  it("is past_due in the billing grace period, then billing_retry, then expired", () => {
    const lapsed = tx({ expiresDate: NOW.getTime() - DAY });
    expect(appleState(lapsed, renewal({ gracePeriodExpiresDate: NOW.getTime() + 5 * DAY }), NOW)).toEqual({
      status: "past_due",
      expiresAt: new Date(NOW.getTime() + 5 * DAY),
      autoRenew: true,
    });
    expect(appleState(lapsed, renewal({ isInBillingRetryPeriod: true }), NOW).status).toBe("billing_retry");
    expect(appleState(lapsed, renewal({ autoRenewStatus: 0 }), NOW)).toMatchObject({ status: "expired", autoRenew: false });
  });

  it("carries a known grace period when the app posts a transaction without renewal info", () => {
    const lapsed = tx({ expiresDate: NOW.getTime() - DAY });
    const graceEndsAt = new Date(NOW.getTime() + DAY);
    expect(appleState(lapsed, undefined, NOW, { autoRenew: true, graceEndsAt }).status).toBe("past_due");
    expect(appleState(lapsed, undefined, NOW).status).toBe("expired");
  });
});

describe("Google Play state", () => {
  it("maps subscriptionState onto Stripe's statuses", () => {
    expect(googleState(sub("SUBSCRIPTION_STATE_ACTIVE"), NOW)).toMatchObject({ status: "active", autoRenew: true });
    expect(googleState(sub("SUBSCRIPTION_STATE_ACTIVE", { offerPhase: { freeTrial: {} } }), NOW).status).toBe("trialing");
    expect(googleState(sub("SUBSCRIPTION_STATE_IN_GRACE_PERIOD"), NOW).status).toBe("past_due");
    expect(googleState(sub("SUBSCRIPTION_STATE_ON_HOLD"), NOW).status).toBe("on_hold");
    expect(googleState(sub("SUBSCRIPTION_STATE_PAUSED"), NOW).status).toBe("paused");
    expect(googleState(sub("SUBSCRIPTION_STATE_PENDING"), NOW).status).toBe("pending");
    expect(googleState(sub("SUBSCRIPTION_STATE_EXPIRED"), NOW)).toMatchObject({ status: "expired", autoRenew: false });
    expect(() => googleState(sub("SUBSCRIPTION_STATE_UNSPECIFIED"), NOW)).toThrow(/unknown Play subscription state/);
  });

  it("keeps a cancelled subscription until its expiry, without renewal", () => {
    expect(googleState(sub("SUBSCRIPTION_STATE_CANCELED"), NOW)).toMatchObject({ status: "active", autoRenew: false });
    const past = sub("SUBSCRIPTION_STATE_CANCELED", { expiryTime: new Date(NOW.getTime() - DAY).toISOString() });
    expect(googleState(past, NOW)).toMatchObject({ status: "expired", autoRenew: false });
  });
});

describe("store products and ordering", () => {
  it("sells the Stripe lookup keys", () => {
    expect(STORE_PRODUCTS.map((p) => p.id)).toEqual(["vixi_plus_monthly", "vixi_plus_yearly", "vixi_pro_monthly", "vixi_pro_yearly"]);
    expect(productFromId("vixi_pro_yearly")).toEqual({ id: "vixi_pro_yearly", plan: "pro", interval: "year" });
    expect(productFromId("vixi_free_monthly")).toBeNull();
  });

  it("ignores older snapshots and never revives a revoked purchase from the same transaction", () => {
    expect(isStale(row({}), snap({ stateAt: 400 }))).toBe(true);
    expect(isStale(row({}), snap({ stateAt: 500 }))).toBe(false);
    expect(isStale(row({}), snap({ purchasedAt: new Date(900), stateAt: 9999 }))).toBe(true);
    expect(isStale(row({ status: "revoked" }), snap({ stateAt: 9999 }))).toBe(true);
    // A newer transaction (Apple resubscribe after a refund) is applied.
    expect(isStale(row({ status: "revoked" }), snap({ purchasedAt: new Date(2000), stateAt: 1 }))).toBe(false);
  });
});

describe("inside the apps", () => {
  it("is the VixiApp user agent or the vixi_client=app cookie", () => {
    expect(isInApp(h({ "user-agent": "Mozilla/5.0 (iPhone) VixiApp/1.2" }))).toBe(true);
    expect(isInApp(h({ "user-agent": "Mozilla/5.0 Safari", cookie: "a=b; vixi_client=app" }))).toBe(true);
    expect(isInApp(h({ "user-agent": "Mozilla/5.0 Safari", cookie: "vixi_client=web" }))).toBe(false);
    expect(isInApp(h({ "user-agent": "Mozilla/5.0 Safari" }))).toBe(false);
    const jar = new Map([["vixi_client", { value: "app" }]]);
    expect(isInApp(h({}), { get: (n: string) => jar.get(n) })).toBe(true);
    expect(isInApp(h({}), { get: () => undefined })).toBe(false);
  });

  it("remembers ?client=vixi-app in a 30-day cookie that this request already sees", () => {
    const res = proxy(new NextRequest("https://app.vixi.test/account?client=vixi-app", { headers: { cookie: "a=b" } }));
    const set = res.headers.get("set-cookie") ?? "";
    expect(set).toMatch(/vixi_client=app/);
    expect(set).toMatch(/Path=\//);
    expect(set).toMatch(/Max-Age=2592000/);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=lax/i);
    expect(res.headers.get("x-middleware-request-cookie")).toBe("a=b; vixi_client=app");
  });
});

describe("Play Developer API client", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = { client_email: "play@test.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };

  it("exchanges a service-account JWT for a token, reads subscriptionsv2 and acknowledges", async () => {
    const calls: { url: string; method: string; auth: string | null; body: string }[] = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization"), body: String(init?.body ?? "") });
      if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ya29.test", expires_in: 3600 });
      if (url.includes("/tokens/missing")) return new Response("{}", { status: 404 });
      if (url.endsWith(":acknowledge")) return new Response("", { status: 200 });
      return Response.json({ subscriptionState: "SUBSCRIPTION_STATE_ACTIVE" });
    }) as typeof fetch;
    const client = new GooglePlayClient(account, fakeFetch);
    expect(await client.getSubscription("dev.tavix.vixi", "tok/1")).toEqual({ subscriptionState: "SUBSCRIPTION_STATE_ACTIVE" });
    await client.acknowledge("dev.tavix.vixi", "vixi_plus_monthly", "tok/1");
    await expect(client.getSubscription("dev.tavix.vixi", "missing")).rejects.toThrow(PlayPurchaseNotFound);

    expect(calls.filter((c) => c.url.includes("oauth2")).length).toBe(1);
    expect(calls[0]?.body).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
    expect(calls[1]).toMatchObject({
      method: "GET",
      auth: "Bearer ya29.test",
      url: "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/dev.tavix.vixi/purchases/subscriptionsv2/tokens/tok%2F1",
    });
    expect(calls[2]).toMatchObject({
      method: "POST",
      url: "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/dev.tavix.vixi/purchases/subscriptions/vixi_plus_monthly/tokens/tok%2F1:acknowledge",
    });
  });
});

describe("Pub/Sub push authentication", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  beforeEach(async () => {
    process.env.GOOGLE_PLAY_RTDN_AUDIENCE = "https://app.vixi.test/api/billing/google/rtdn";
    setGoogleOidcKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" }] }));
  });
  afterEach(() => {
    setGoogleOidcKeysForTests(undefined);
    delete process.env.GOOGLE_PLAY_RTDN_AUDIENCE;
  });
  const token = (claims: Record<string, unknown>, aud = "https://app.vixi.test/api/billing/google/rtdn", iss = "https://accounts.google.com") =>
    new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime("5m").sign(privateKey);

  it("accepts a Google OIDC token for our audience with a verified email", async () => {
    expect(await verifyPushToken(`Bearer ${await token({ email: "push@x.iam.gserviceaccount.com", email_verified: true })}`)).toBe(true);
    expect(await verifyPushToken(`Bearer ${await token({ email_verified: true }, "https://app.vixi.test/api/billing/google/rtdn", "accounts.google.com")}`)).toBe(true);
  });

  it("refuses other audiences, issuers, unverified emails and missing tokens", async () => {
    expect(await verifyPushToken(`Bearer ${await token({ email_verified: true }, "https://elsewhere.test")}`)).toBe(false);
    expect(await verifyPushToken(`Bearer ${await token({ email_verified: true }, undefined, "https://evil.test")}`)).toBe(false);
    expect(await verifyPushToken(`Bearer ${await token({ email_verified: false })}`)).toBe(false);
    expect(await verifyPushToken(null)).toBe(false);
  });
});
