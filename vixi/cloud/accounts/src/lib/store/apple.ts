import { ApiError, type ApiUser } from "../api";
import { planForUser } from "../instances";
import { logger } from "../logger";
import type { PlanId } from "../plans";
import { StoreVerificationError, verifyAppleJws } from "./apple-jws";
import {
  applySnapshot,
  findStoreSubscription,
  markNotification,
  productFromId,
  shortId,
  storeEnabled,
  unmarkNotification,
  userForAccountToken,
  type ApplyResult,
  type StoreSnapshot,
} from "./subscriptions";

/**
 * App Store subscriptions. The app posts every StoreKit 2 transaction it sees
 * (`POST /api/billing/apple/transactions`) and Apple posts App Store Server Notifications V2
 * (`POST /api/billing/apple/notifications`); both are App Store-signed JWS, verified against
 * Apple's root before anything is read from them. One row per original transaction id.
 */

/** JWSTransactionDecodedPayload (the fields Vixi uses). Dates are ms since the epoch. */
export interface AppleTransaction {
  transactionId: string;
  originalTransactionId: string;
  bundleId: string;
  productId: string;
  type?: string;
  purchaseDate: number;
  expiresDate?: number;
  revocationDate?: number;
  isUpgraded?: boolean;
  appAccountToken?: string;
  environment: string;
  offerType?: number;
  offerDiscountType?: string;
  price?: number;
  signedDate: number;
}

/** JWSRenewalInfoDecodedPayload (the fields Vixi uses). */
export interface AppleRenewalInfo {
  originalTransactionId: string;
  autoRenewStatus?: number;
  gracePeriodExpiresDate?: number;
  isInBillingRetryPeriod?: boolean;
  signedDate: number;
}

/** ResponseBodyV2DecodedPayload. */
export interface AppleNotification {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  signedDate: number;
  data?: {
    bundleId?: string;
    environment?: string;
    signedTransactionInfo?: string;
    signedRenewalInfo?: string;
  };
}

export interface AppleState {
  status: string;
  expiresAt: Date | null;
  autoRenew: boolean;
}

/** Introductory offer (offerType 1) that costs nothing: a free trial. */
function isFreeTrial(tx: AppleTransaction): boolean {
  return tx.offerType === 1 && (tx.offerDiscountType === "FREE_TRIAL" || (tx.offerDiscountType === undefined && tx.price === 0));
}

/**
 * The subscription's state from its latest transaction and renewal info. Without renewal info (the
 * app's own post), the auto-renew flag and any grace period already known are carried over.
 */
export function appleState(
  tx: AppleTransaction,
  renewal: AppleRenewalInfo | undefined,
  now: Date,
  known?: { autoRenew: boolean; graceEndsAt: Date | null },
): AppleState {
  if (tx.revocationDate) return { status: "revoked", expiresAt: new Date(tx.revocationDate), autoRenew: false };
  const autoRenew = renewal ? renewal.autoRenewStatus === 1 : (known?.autoRenew ?? true);
  const expires = tx.expiresDate ? new Date(tx.expiresDate) : null;
  if (expires && expires > now) return { status: isFreeTrial(tx) ? "trialing" : "active", expiresAt: expires, autoRenew };
  const grace = renewal ? (renewal.gracePeriodExpiresDate ? new Date(renewal.gracePeriodExpiresDate) : null) : (known?.graceEndsAt ?? null);
  if (grace && grace > now) return { status: "past_due", expiresAt: grace, autoRenew };
  if (renewal?.isInBillingRetryPeriod) return { status: "billing_retry", expiresAt: expires, autoRenew };
  return { status: "expired", expiresAt: expires, autoRenew: false };
}

function bundleId(): string {
  return process.env.APPLE_BUNDLE_ID?.trim() || "dev.tavix.vixi";
}

export class AppleRejection extends Error {
  constructor(
    readonly code: "invalid_transaction" | "wrong_app" | "unknown_product",
    message: string,
  ) {
    super(message);
  }
}

/** Verify a transaction JWS and check it is one of this app's subscription products. */
export async function verifyTransaction(jws: string): Promise<AppleTransaction> {
  let tx: AppleTransaction;
  try {
    tx = await verifyAppleJws<AppleTransaction>(jws);
  } catch (err) {
    if (err instanceof StoreVerificationError) throw new AppleRejection("invalid_transaction", err.message);
    throw err;
  }
  if (typeof tx.originalTransactionId !== "string" || typeof tx.productId !== "string" || typeof tx.purchaseDate !== "number") {
    throw new AppleRejection("invalid_transaction", "transaction payload is incomplete");
  }
  if (tx.bundleId !== bundleId()) throw new AppleRejection("wrong_app", "transaction is for another app");
  if (!productFromId(tx.productId) || (tx.type && tx.type !== "Auto-Renewable Subscription")) {
    throw new AppleRejection("unknown_product", `not a Vixi subscription product: ${tx.productId}`);
  }
  return tx;
}

/** The snapshot to store for a verified transaction (and renewal info, when Apple sent it). */
export function appleSnapshot(tx: AppleTransaction, renewal: AppleRenewalInfo | undefined, stateAt: number, state: AppleState): StoreSnapshot {
  const product = productFromId(tx.productId);
  if (!product) throw new AppleRejection("unknown_product", `not a Vixi subscription product: ${tx.productId}`);
  return {
    store: "apple",
    storeId: tx.originalTransactionId,
    productId: tx.productId,
    plan: product.plan,
    interval: product.interval,
    ...state,
    environment: tx.environment === "Sandbox" ? "Sandbox" : "Production",
    latestTransactionId: tx.transactionId,
    purchasedAt: new Date(tx.purchaseDate),
    stateAt: Math.max(stateAt, renewal?.signedDate ?? 0),
  };
}

/** `POST /api/billing/apple/transactions`: store a transaction the app saw; returns the plan. */
export async function acceptAppleTransaction(u: ApiUser, signedTransaction: string): Promise<{ plan: PlanId }> {
  if (!storeEnabled("apple")) throw new ApiError(503, "store_disabled", "App Store purchases aren't available yet.");
  let tx: AppleTransaction;
  try {
    tx = await verifyTransaction(signedTransaction);
  } catch (err) {
    if (err instanceof AppleRejection) {
      logger.warn({ userId: u.id, reason: err.message }, "apple: transaction refused");
      throw new ApiError(400, err.code, "This purchase couldn't be verified with the App Store.");
    }
    throw err;
  }
  // An upgraded transaction has been replaced by a newer one in the same subscription; nothing to store.
  if (!tx.isUpgraded) {
    const prev = await findStoreSubscription("apple", tx.originalTransactionId);
    const known = prev
      ? { autoRenew: prev.autoRenew, graceEndsAt: prev.status === "past_due" && prev.latestTransactionId === tx.transactionId ? prev.expiresAt : null }
      : undefined;
    const snap = appleSnapshot(tx, undefined, tx.signedDate, appleState(tx, undefined, new Date(), known));
    const result = await applySnapshot(snap, { tokenUser: await userForAccountToken(tx.appAccountToken), caller: u.id });
    logResult("transaction", tx, result);
  }
  return { plan: await planForUser(u.id) };
}

export type NotificationOutcome = "processed" | "duplicate" | "ignored" | "test";

/** Verification failure of the outer payload: the request is answered 400 (not retried). */
export class AppleNotificationRejected extends Error {}

/** `POST /api/billing/apple/notifications`: App Store Server Notifications V2. */
export async function processAppleNotification(signedPayload: string): Promise<NotificationOutcome> {
  let n: AppleNotification;
  try {
    n = await verifyAppleJws<AppleNotification>(signedPayload);
  } catch (err) {
    if (err instanceof StoreVerificationError) throw new AppleNotificationRejected(err.message);
    throw err;
  }
  if (typeof n.notificationUUID !== "string" || typeof n.notificationType !== "string") throw new AppleNotificationRejected("not a notification");
  const log = { notification: n.notificationUUID, type: n.notificationType, subtype: n.subtype, environment: n.data?.environment };
  if (n.notificationType === "TEST") {
    logger.info(log, "apple: test notification received");
    return "test";
  }
  if (n.data?.bundleId !== bundleId()) {
    logger.warn({ ...log, bundleId: n.data?.bundleId }, "apple: notification for another app");
    return "ignored";
  }
  if (!(await markNotification("apple", n.notificationUUID, n.notificationType))) return "duplicate";
  try {
    return await applyNotification(n, log);
  } catch (err) {
    // Let Apple's retry run it again.
    await unmarkNotification("apple", n.notificationUUID);
    throw err;
  }
}

async function applyNotification(n: AppleNotification, log: Record<string, unknown>): Promise<NotificationOutcome> {
  const signedTx = n.data?.signedTransactionInfo;
  if (!signedTx) {
    logger.info(log, "apple: notification without a transaction");
    return "ignored";
  }
  let tx: AppleTransaction;
  let renewal: AppleRenewalInfo | undefined;
  try {
    tx = await verifyTransaction(signedTx);
    renewal = n.data?.signedRenewalInfo ? await verifyAppleJws<AppleRenewalInfo>(n.data.signedRenewalInfo) : undefined;
  } catch (err) {
    if (err instanceof AppleRejection || err instanceof StoreVerificationError) {
      logger.warn({ ...log, reason: err.message }, "apple: notification transaction refused");
      return "ignored";
    }
    throw err;
  }
  if (renewal && renewal.originalTransactionId !== tx.originalTransactionId) {
    logger.warn(log, "apple: renewal info is for another subscription");
    renewal = undefined;
  }
  if (tx.isUpgraded) return "ignored";
  const snap = appleSnapshot(tx, renewal, Math.max(n.signedDate, tx.signedDate), appleState(tx, renewal, new Date()));
  const result = await applySnapshot(snap, { tokenUser: await userForAccountToken(tx.appAccountToken), caller: null });
  logResult(n.notificationType, tx, result);
  return "processed";
}

function logResult(via: string, tx: AppleTransaction, result: ApplyResult): void {
  const base = { via, purchase: shortId(tx.originalTransactionId), product: tx.productId, environment: tx.environment };
  if (result.outcome === "unlinked") logger.warn(base, "apple: subscription for no known account");
  else logger.info({ ...base, userId: result.userId, outcome: result.outcome, status: result.row.status }, "apple: subscription stored");
}
