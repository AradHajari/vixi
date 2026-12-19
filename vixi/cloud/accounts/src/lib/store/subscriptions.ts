import { and, eq, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { auditEvent, storeAccount, storeNotification, storeSubscription } from "@/db/schema/app";
import { ApiError } from "../api";
import { planForUser } from "../instances";
import { requestSync } from "../jobs";
import { logger } from "../logger";
import { PERSONAL_PLAN_IDS, priceLookupKey, type BillingInterval, type PersonalPlanId } from "../plans";

/**
 * The store-neutral half of in-app purchases: products, the per-user account token, and writing a
 * verified store snapshot. Like the Stripe webhook, state only ever comes from what the store
 * itself signed or answered; writes for one purchase are serialised with an advisory lock, older
 * snapshots are ignored, changes are audited, and the provisioner is told after commit.
 */

export type Store = "apple" | "google";
export type StoreSubscriptionRow = typeof storeSubscription.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Statuses beyond Stripe's entitled three (active, trialing, past_due). None of these grant a plan:
 * `expired`, `revoked` (refunded or voided), `billing_retry` (Apple, payment failing with no grace),
 * `on_hold`, `paused`, `pending` (Google), `replaced` (Google: a newer purchase token took over).
 */
const TERMINAL = new Set(["revoked", "replaced"]);

export interface StoreProduct {
  id: string;
  plan: PersonalPlanId;
  interval: BillingInterval;
}

/** The in-app products: the Stripe lookup keys, identical in both stores. */
export const STORE_PRODUCTS: readonly StoreProduct[] = PERSONAL_PLAN_IDS.flatMap((plan) =>
  (["month", "year"] as const).map((interval) => ({ id: priceLookupKey(plan, interval), plan, interval })),
);

export function productFromId(productId: string): StoreProduct | null {
  return STORE_PRODUCTS.find((p) => p.id === productId) ?? null;
}

export function storeEnabled(store: Store): boolean {
  return (store === "apple" ? process.env.VIXI_IAP_APPLE : process.env.VIXI_IAP_GOOGLE) === "true";
}

/** The user's stable store account token (StoreKit appAccountToken / Play obfuscatedAccountId). */
export async function ensureAccountToken(userId: string, db: Db = getDb()): Promise<string> {
  await db.insert(storeAccount).values({ userId }).onConflictDoNothing();
  const rows = await db.select({ token: storeAccount.accountToken }).from(storeAccount).where(eq(storeAccount.userId, userId)).limit(1);
  if (!rows[0]) throw new Error("store account insert failed");
  return rows[0].token;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function userForAccountToken(token: string | null | undefined, db: Db = getDb()): Promise<string | null> {
  if (!token || !UUID.test(token)) return null;
  const rows = await db.select({ userId: storeAccount.userId }).from(storeAccount).where(eq(storeAccount.accountToken, token.toLowerCase())).limit(1);
  return rows[0]?.userId ?? null;
}

export async function findStoreSubscription(store: Store, storeId: string, db: Db | Tx = getDb()): Promise<StoreSubscriptionRow | undefined> {
  const rows = await db
    .select()
    .from(storeSubscription)
    .where(and(eq(storeSubscription.store, store), eq(storeSubscription.storeId, storeId)))
    .limit(1);
  return rows[0];
}

/** Record a store notification id; false when it was already processed. */
export async function markNotification(store: Store, id: string, type: string, db: Db = getDb()): Promise<boolean> {
  const fresh = await db.insert(storeNotification).values({ store, id, type }).onConflictDoNothing().returning({ id: storeNotification.id });
  return fresh.length > 0;
}

/** Forget a notification id, so the store's retry of a failed delivery is processed again. */
export async function unmarkNotification(store: Store, id: string, db: Db = getDb()): Promise<void> {
  await db.delete(storeNotification).where(and(eq(storeNotification.store, store), eq(storeNotification.id, id)));
}

/** A store's verified view of one subscription, ready to store. */
export interface StoreSnapshot {
  store: Store;
  storeId: string;
  productId: string;
  plan: PersonalPlanId;
  interval: BillingInterval;
  status: string;
  expiresAt: Date | null;
  autoRenew: boolean;
  environment: string;
  latestTransactionId: string | null;
  purchasedAt: Date | null;
  /** Ordering key (ms): Apple's signedDate, or when the Play API was read. */
  stateAt: number;
}

export interface ApplyOptions {
  /** The user the purchase's account token names, if it names one. */
  tokenUser: string | null;
  /** The signed-in user posting it (purchase endpoints); null for store notifications. */
  caller: string | null;
  /** Google: the purchase token this one replaces; its row is marked `replaced`. */
  replaces?: string | null;
  db?: Db;
}

export type ApplyResult =
  | { outcome: "applied" | "stale"; userId: string; row: StoreSubscriptionRow }
  | { outcome: "unlinked" };

/** A newer snapshot wins; an older one (or one that would revive a revoked purchase) is ignored. */
export function isStale(prev: StoreSubscriptionRow, next: StoreSnapshot): boolean {
  const prevPurchase = prev.purchasedAt?.getTime() ?? 0;
  const nextPurchase = next.purchasedAt?.getTime() ?? 0;
  if (nextPurchase < prevPurchase) return true;
  if (nextPurchase > prevPurchase) return false;
  if (TERMINAL.has(prev.status) && !TERMINAL.has(next.status)) return true;
  return next.stateAt < prev.stateAt;
}

const PURCHASE_ELSEWHERE = () =>
  new ApiError(403, "purchase_belongs_to_another_account", "This purchase belongs to a different Vixi account. Sign in to that account to use it.");

/**
 * Store a verified snapshot. The purchase belongs to the user it is already linked to, else to the
 * user whose account token it carries (or who owns the purchase it replaces). A caller who is not
 * that user gets 403; a notification for a purchase nobody owns is reported as `unlinked`.
 */
export async function applySnapshot(snap: StoreSnapshot, opts: ApplyOptions): Promise<ApplyResult> {
  const db = opts.db ?? getDb();
  const changed = new Set<string>();
  const result = await db.transaction(async (tx): Promise<ApplyResult> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${snap.store}:${snap.storeId}`}))`);
    const prev = await findStoreSubscription(snap.store, snap.storeId, tx);
    const replaced = opts.replaces ? await findStoreSubscription(snap.store, opts.replaces, tx) : undefined;
    const owner = prev?.userId ?? opts.tokenUser ?? replaced?.userId ?? null;
    if (opts.caller && owner !== opts.caller) throw PURCHASE_ELSEWHERE();
    if (!owner) return { outcome: "unlinked" };

    if (replaced && replaced.userId === owner && replaced.status !== "replaced") {
      await tx
        .update(storeSubscription)
        .set({ status: "replaced", supersededBy: snap.storeId, autoRenew: false })
        .where(eq(storeSubscription.id, replaced.id));
      await tx.insert(auditEvent).values({
        userId: owner,
        action: "billing.store_subscription",
        data: { store: snap.store, purchase: shortId(replaced.storeId), from: replaced.status, to: "replaced", plan: replaced.plan },
      });
      changed.add(owner);
    }

    if (prev && isStale(prev, snap)) {
      logger.info({ store: snap.store, purchase: shortId(snap.storeId), prev: prev.status, next: snap.status }, "store: ignoring older snapshot");
      return { outcome: "stale", userId: owner, row: prev };
    }
    const values = { ...snap, userId: owner };
    const [row] = await tx
      .insert(storeSubscription)
      .values(values)
      .onConflictDoUpdate({ target: [storeSubscription.store, storeSubscription.storeId], set: { ...values, updatedAt: new Date() } })
      .returning();
    if (!row) throw new Error("store subscription upsert returned nothing");
    if (!prev || prev.status !== snap.status || prev.plan !== snap.plan) {
      await tx.insert(auditEvent).values({
        userId: owner,
        action: "billing.store_subscription",
        data: { store: snap.store, purchase: shortId(snap.storeId), from: prev?.status ?? null, to: snap.status, plan: snap.plan, environment: snap.environment },
      });
      changed.add(owner);
    } else if (prev.expiresAt?.getTime() !== snap.expiresAt?.getTime()) {
      changed.add(owner);
    }
    return { outcome: "applied", userId: owner, row };
  });

  for (const userId of changed) await planMaybeChanged(userId, snap.store);
  return result;
}

/** Mark a purchase revoked (Play voided purchase). Returns the owner, or null when unknown. */
export async function revokeStoreSubscription(store: Store, storeId: string, reason: string, db: Db = getDb()): Promise<string | null> {
  const userId = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${store}:${storeId}`}))`);
    const prev = await findStoreSubscription(store, storeId, tx);
    if (!prev || prev.status === "revoked") return null;
    await tx.update(storeSubscription).set({ status: "revoked", autoRenew: false, stateAt: Date.now() }).where(eq(storeSubscription.id, prev.id));
    await tx.insert(auditEvent).values({
      userId: prev.userId,
      action: "billing.store_subscription",
      data: { store, purchase: shortId(storeId), from: prev.status, to: "revoked", plan: prev.plan, reason },
    });
    return prev.userId;
  });
  if (userId) await planMaybeChanged(userId, store);
  return userId;
}

async function planMaybeChanged(userId: string, store: Store): Promise<void> {
  const plan = await planForUser(userId);
  logger.info({ userId, plan, store }, "store: entitlement updated");
  // The provisioner compares the plan with what it last applied, so this is safe to send always.
  await requestSync(userId, "plan-changed");
}

/** Purchase identifiers in logs and audit rows: enough to correlate, not the whole Play token. */
export function shortId(id: string): string {
  return id.length > 24 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
}
