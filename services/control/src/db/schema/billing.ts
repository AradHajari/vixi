// Plan subscriptions, trials, plan state, and multi-channel subscription sources.
import { sql } from "drizzle-orm";
import {
  boolean, index, integer, jsonb, pgTable, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { createdAt, ts } from "./common";
import { users } from "./core";

/** Hermes plan subscriptions (docs/BILLING.md): one row per processor subscription, kept after it ends. */
export const subscriptions = pgTable("subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  processor: text("processor").notNull(),
  processorSubscriptionId: text("processor_subscription_id").notNull(),
  customerId: text("customer_id").notNull(),
  plan: text("plan", { enum: ["plus", "pro"] }).notNull(),
  interval: text("interval", { enum: ["month", "year"] }).notNull(),
  /** Processor status: trialing | active | past_due | canceled | unpaid | incomplete | incomplete_expired | paused. */
  status: text("status").notNull(),
  trialStart: ts("trial_start"),
  trialEnd: ts("trial_end"),
  currentPeriodStart: ts("current_period_start"),
  currentPeriodEnd: ts("current_period_end"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  endedAt: ts("ended_at"),
  /** Our payment_methods.id of the card it is charged to. */
  paymentMethodId: uuid("payment_method_id"),
  scheduledPlan: text("scheduled_plan", { enum: ["plus", "pro"] }),
  scheduledInterval: text("scheduled_interval", { enum: ["month", "year"] }),
  scheduledAt: ts("scheduled_at"),
  latestInvoiceId: text("latest_invoice_id"),
  latestInvoiceStatus: text("latest_invoice_status"),
  /** Next payment retry: the processor's (next_payment_attempt) or, when it isn't retrying, ours (services/dunning.ts). */
  nextPaymentAttempt: ts("next_payment_attempt"),
  /** `next_payment_attempt` is our own retry (services/dunning.ts), not the processor's. */
  nextAttemptOurs: boolean("next_attempt_ours").notNull().default(false),
  /** When it first went past_due (our clock; the grace period runs from here). Cleared when it leaves past_due. */
  pastDueSince: ts("past_due_since"),
  /** Why it ended (terminal statuses): the renewal was never paid, or it was canceled. */
  endReason: text("end_reason", { enum: ["payment_failed", "canceled"] }),
  trialRemindedAt: ts("trial_reminded_at"),
  syncedAt: ts("synced_at").notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("subscriptions_user_idx").on(t.userId, t.createdAt),
  uniqueIndex("subscriptions_processor_uq").on(t.processor, t.processorSubscriptionId),
  index("subscriptions_status_idx").on(t.status),
]);

/**
 * Free trials granted: one per account and one per card fingerprint (unique indexes make the check race-free). Not
 * deleted with the account (no FK) so a deleted-and-recreated account can't reuse a card's trial.
 */
export const trials = pgTable("trials", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  fingerprint: text("fingerprint"),
  plan: text("plan").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("trials_user_uq").on(t.userId), uniqueIndex("trials_fingerprint_uq").on(t.fingerprint)]);

/** The plan last applied to a user's entitlements (model key, instance model, feature settings). */
export const planState = pgTable("plan_state", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  plan: text("plan", { enum: ["free", "plus", "pro"] }).notNull(),
  /** The plan the LiteLLM key was last updated for (null: not yet / failed → the reconcile job retries). */
  keyPlan: text("key_plan"),
  changedAt: ts("changed_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * In-app purchase sources (0053, docs/runbooks/in-app-purchases.md): one row per store subscription — App Store
 * original transaction id, Google Play purchase token. Website plans stay in `subscriptions` (Stripe). The plan a user
 * gets is the highest entitled source across both (services/plan.ts).
 */
export const subscriptionSources = pgTable("subscription_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** qa: a complimentary plan for an @example.com test account (ops CLI comp-test-plan, services/qa-comp.ts); never billed. */
  provider: text("provider", { enum: ["stripe", "apple", "google", "qa"] }).notNull(),
  /** apple: originalTransactionId; google: purchaseToken; qa: `qa:<user id>` (one comp per account). */
  externalId: text("external_id").notNull(),
  productId: text("product_id").notNull(),
  plan: text("plan", { enum: ["plus", "pro"] }).notNull(),
  interval: text("interval", { enum: ["month", "year"] }),
  status: text("status", { enum: ["active", "trialing", "grace", "canceled", "expired", "refunded"] }).notNull(),
  expiresAt: ts("expires_at"),
  renewsAt: ts("renews_at"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  scheduledPlan: text("scheduled_plan", { enum: ["plus", "pro"] }),
  scheduledAt: ts("scheduled_at"),
  /** apple: latest transactionId; google: latestOrderId. */
  latestTransactionId: text("latest_transaction_id"),
  /** google: the purchase token this one replaced (upgrade / resubscribe). */
  linkedExternalId: text("linked_external_id"),
  sandbox: boolean("sandbox").notNull().default(false),
  /** Store signedDate / event time of the state stored here: older snapshots are ignored. */
  lastSignedAt: ts("last_signed_at"),
  raw: jsonb("raw"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("subscription_sources_external_uq").on(t.provider, t.externalId),
  index("subscription_sources_user_idx").on(t.userId, t.provider),
]);
