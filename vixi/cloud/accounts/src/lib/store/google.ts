import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { ApiError, type ApiUser } from "../api";
import { planForUser } from "../instances";
import { logger } from "../logger";
import type { PlanId } from "../plans";
import { getPlayApi, PlayPurchaseNotFound, type PlayApi, type PlaySubscription } from "./google-play";
import {
  applySnapshot,
  markNotification,
  productFromId,
  revokeStoreSubscription,
  shortId,
  storeEnabled,
  unmarkNotification,
  userForAccountToken,
  type ApplyResult,
  type StoreSnapshot,
} from "./subscriptions";

/**
 * Google Play subscriptions. The app posts each purchase (`POST /api/billing/google/purchases`) and
 * Play sends Real-time developer notifications through Pub/Sub (`POST /api/billing/google/rtdn`).
 * Either way the purchase is re-read from the Play Developer API; nothing in the request is trusted
 * for state. One row per purchase token; a token that replaces another (`linkedPurchaseToken`:
 * upgrade, downgrade, resubscribe) marks the older row `replaced`.
 */

export interface GoogleState {
  status: string;
  expiresAt: Date | null;
  autoRenew: boolean;
}

/** Play's subscriptionState in Stripe's words (ENTITLED_STATUSES: active, trialing, past_due). */
export function googleState(sub: PlaySubscription, now: Date): GoogleState {
  const item = sub.lineItems?.[0];
  const expiresAt = item?.expiryTime ? new Date(item.expiryTime) : null;
  const autoRenew = Boolean(item?.autoRenewingPlan?.autoRenewEnabled);
  const live = item?.offerPhase?.freeTrial ? "trialing" : "active";
  switch (sub.subscriptionState) {
    case "SUBSCRIPTION_STATE_ACTIVE":
      return { status: live, expiresAt, autoRenew };
    case "SUBSCRIPTION_STATE_IN_GRACE_PERIOD":
      return { status: "past_due", expiresAt, autoRenew };
    case "SUBSCRIPTION_STATE_CANCELED":
      // Cancelled by the user: still paid for until the period ends, and will not renew.
      return expiresAt && expiresAt > now ? { status: live, expiresAt, autoRenew: false } : { status: "expired", expiresAt, autoRenew: false };
    case "SUBSCRIPTION_STATE_ON_HOLD":
      return { status: "on_hold", expiresAt, autoRenew };
    case "SUBSCRIPTION_STATE_PAUSED":
      return { status: "paused", expiresAt, autoRenew };
    case "SUBSCRIPTION_STATE_PENDING":
      return { status: "pending", expiresAt, autoRenew };
    case "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED":
      return { status: "canceled", expiresAt, autoRenew: false };
    case "SUBSCRIPTION_STATE_EXPIRED":
      return { status: "expired", expiresAt, autoRenew: false };
    default:
      throw new Error(`unknown Play subscription state: ${String(sub.subscriptionState)}`);
  }
}

function packageName(): string {
  return process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() || "dev.tavix.vixi";
}

function playOrThrow(): PlayApi {
  const api = getPlayApi();
  if (!api) throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not set");
  return api;
}

export function googleSnapshot(purchaseToken: string, sub: PlaySubscription, readAt: number): StoreSnapshot | null {
  const item = sub.lineItems?.[0];
  const product = item?.productId ? productFromId(item.productId) : null;
  if (!item?.productId || !product) return null;
  return {
    store: "google",
    storeId: purchaseToken,
    productId: item.productId,
    plan: product.plan,
    interval: product.interval,
    ...googleState(sub, new Date(readAt)),
    environment: sub.testPurchase ? "Sandbox" : "Production",
    latestTransactionId: sub.latestOrderId ?? item.latestSuccessfulOrderId ?? null,
    purchasedAt: sub.startTime ? new Date(sub.startTime) : null,
    stateAt: readAt,
  };
}

interface SyncResult {
  result: ApplyResult | null;
  productId: string | null;
}

/** Read a purchase token from Play, store it, and acknowledge it once it has an owner. */
async function syncPurchase(purchaseToken: string, caller: string | null, expectProduct?: string): Promise<SyncResult> {
  const api = playOrThrow();
  const readAt = Date.now();
  const sub = await api.getSubscription(packageName(), purchaseToken);
  const snap = googleSnapshot(purchaseToken, sub, readAt);
  const productId = sub.lineItems?.[0]?.productId ?? null;
  if (!snap) {
    logger.warn({ purchase: shortId(purchaseToken), product: productId }, "google: not a Vixi subscription product");
    if (caller) throw new ApiError(400, "unknown_product", "This purchase isn't a Vixi plan.");
    return { result: null, productId };
  }
  if (expectProduct && expectProduct !== snap.productId) {
    throw new ApiError(400, "product_mismatch", "This purchase is for a different product.");
  }
  const tokenUser = await userForAccountToken(sub.externalAccountIdentifiers?.obfuscatedExternalAccountId);
  const result = await applySnapshot(snap, { tokenUser, caller, replaces: sub.linkedPurchaseToken ?? null });
  const base = { purchase: shortId(purchaseToken), product: snap.productId, environment: snap.environment, state: sub.subscriptionState };
  if (result.outcome === "unlinked") {
    // Not acknowledged: Play refunds an unacknowledged purchase after three days.
    logger.warn(base, "google: subscription for no known account");
    return { result, productId };
  }
  logger.info({ ...base, userId: result.userId, outcome: result.outcome, status: result.row.status }, "google: subscription stored");
  if (sub.acknowledgementState === "ACKNOWLEDGEMENT_STATE_PENDING" && sub.subscriptionState !== "SUBSCRIPTION_STATE_PENDING") {
    await api.acknowledge(packageName(), snap.productId, purchaseToken);
    logger.info({ ...base, userId: result.userId }, "google: purchase acknowledged");
  }
  return { result, productId };
}

/** `POST /api/billing/google/purchases`: verify, store and acknowledge a purchase; returns the plan. */
export async function acceptGooglePurchase(u: ApiUser, productId: string, purchaseToken: string): Promise<{ plan: PlanId }> {
  if (!storeEnabled("google")) throw new ApiError(503, "store_disabled", "Google Play purchases aren't available yet.");
  if (!productFromId(productId)) throw new ApiError(400, "unknown_product", "This purchase isn't a Vixi plan.");
  try {
    await syncPurchase(purchaseToken, u.id, productId);
  } catch (err) {
    if (err instanceof PlayPurchaseNotFound) {
      logger.warn({ userId: u.id, purchase: shortId(purchaseToken) }, "google: purchase token unknown to Play");
      throw new ApiError(400, "invalid_purchase", "This purchase couldn't be verified with Google Play.");
    }
    throw err;
  }
  return { plan: await planForUser(u.id) };
}

// ---------------------------------------------------------------- RTDN (Pub/Sub push)

const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];
let googleKeys: JWTVerifyGetKey | undefined;

export function setGoogleOidcKeysForTests(keys: JWTVerifyGetKey | undefined): void {
  googleKeys = keys;
}

/** Pub/Sub push authentication: a Google-signed OIDC token for our audience. */
export async function verifyPushToken(authorization: string | null): Promise<boolean> {
  const audience = process.env.GOOGLE_PLAY_RTDN_AUDIENCE?.trim();
  const m = authorization ? /^Bearer\s+(\S+)$/i.exec(authorization) : null;
  if (!audience || !m?.[1]) return false;
  googleKeys ??= createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
  try {
    const { payload } = await jwtVerify(m[1], googleKeys, { issuer: GOOGLE_ISSUERS, audience, algorithms: ["RS256"], clockTolerance: 30 });
    return payload.email_verified === true;
  } catch {
    return false;
  }
}

interface DeveloperNotification {
  packageName?: string;
  subscriptionNotification?: { notificationType?: number; purchaseToken?: string };
  voidedPurchaseNotification?: { purchaseToken?: string; orderId?: string; productType?: number; refundType?: number };
  testNotification?: object;
}

export interface PushBody {
  message?: { data?: string; messageId?: string; message_id?: string };
}

export type RtdnOutcome = "processed" | "duplicate" | "ignored" | "test";

/** Voided purchase of a subscription (PRODUCT_TYPE_SUBSCRIPTION). */
const VOIDED_SUBSCRIPTION = 1;

/** Handle one Pub/Sub push. Throws on failures worth a retry (the route answers 500). */
export async function processRtdn(body: PushBody): Promise<RtdnOutcome> {
  const messageId = body.message?.messageId ?? body.message?.message_id;
  let n: DeveloperNotification;
  try {
    n = JSON.parse(Buffer.from(body.message?.data ?? "", "base64").toString("utf8")) as DeveloperNotification;
  } catch {
    logger.warn({ messageId }, "google: RTDN message is not JSON");
    return "ignored";
  }
  if (n.packageName !== packageName()) {
    logger.warn({ messageId, packageName: n.packageName }, "google: RTDN for another app");
    return "ignored";
  }
  if (n.testNotification) {
    logger.info({ messageId }, "google: test notification received");
    return "test";
  }
  const kind = n.subscriptionNotification ? "subscription" : n.voidedPurchaseNotification ? "voided" : "other";
  if (kind === "other") return "ignored";
  if (messageId && !(await markNotification("google", messageId, kind))) return "duplicate";
  try {
    return await applyRtdn(n, messageId);
  } catch (err) {
    if (messageId) await unmarkNotification("google", messageId);
    throw err;
  }
}

async function applyRtdn(n: DeveloperNotification, messageId: string | undefined): Promise<RtdnOutcome> {
  const voided = n.voidedPurchaseNotification;
  if (voided) {
    if (voided.productType !== VOIDED_SUBSCRIPTION || !voided.purchaseToken) return "ignored";
    const userId = await revokeStoreSubscription("google", voided.purchaseToken, "voided");
    logger.info({ messageId, purchase: shortId(voided.purchaseToken), userId }, "google: voided purchase");
    return "processed";
  }
  const token = n.subscriptionNotification?.purchaseToken;
  if (!token) return "ignored";
  try {
    await syncPurchase(token, null);
  } catch (err) {
    if (err instanceof PlayPurchaseNotFound) {
      logger.warn({ messageId, purchase: shortId(token) }, "google: RTDN for a token Play does not know");
      return "ignored";
    }
    throw err;
  }
  return "processed";
}
