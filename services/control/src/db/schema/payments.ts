// Payments, mandates, ledger, payment methods, passkeys, and processor webhooks.
import { sql } from "drizzle-orm";
import {
  bigint, boolean, check, doublePrecision, index, integer, jsonb, pgTable, text, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { createdAt, money, ts } from "./common";
import { devices, users } from "./core";

/** Payment requests (v1 name "mandates"). Money in integer minor units. docs/PAYMENTS.md */
export const mandates = pgTable("mandates", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  sessionId: text("session_id"),
  toolCallId: text("tool_call_id"),
  merchant: text("merchant").notNull(),
  merchantDomain: text("merchant_domain"),
  purpose: text("purpose").notNull(),
  amountMinor: money("amount_minor").notNull(),
  currency: text("currency").notNull(),
  items: jsonb("items").notNull(),
  expiresAt: ts("expires_at").notNull(),
  status: text("status", {
    enum: ["proposed", "processing", "requires_action", "authorized", "succeeded", "partially_refunded", "refunded", "declined", "expired", "failed", "canceled"],
  }).notNull().default("proposed"),
  newMerchant: boolean("new_merchant").notNull().default(false),
  capCurrency: text("cap_currency").notNull(),
  capAmountMinor: money("cap_amount_minor").notNull(),
  fxRate: doublePrecision("fx_rate"),
  paymentMethodId: uuid("payment_method_id"),
  approvalHash: text("approval_hash"),
  approvedVia: text("approved_via", { enum: ["passkey", "device", "auto"] }),
  /** Device that approved (device key) or the passkey id. */
  signedByDevice: uuid("signed_by_device"),
  passkeyId: uuid("passkey_id"),
  signature: text("signature"),
  signedAt: ts("signed_at"),
  processor: text("processor"),
  processorPaymentId: text("processor_payment_id"),
  amountAuthorizedMinor: money("amount_authorized_minor").notNull().default(0),
  amountCapturedMinor: money("amount_captured_minor").notNull().default(0),
  amountRefundedMinor: money("amount_refunded_minor").notNull().default(0),
  receiptUrl: text("receipt_url"),
  failureReason: text("failure_reason"),
  usedAt: ts("used_at"),
  /** v3 routes (docs/PAYMENTS.md "Payment routes"): the offered PaymentRoute[] in preference order. */
  routes: jsonb("routes").notNull().default([]),
  /** Approved route; null on pre-v3 payments (charged on Hermes' own Stripe account). */
  route: text("route", { enum: ["network_token", "merchant_api", "merchant_account"] }),
  /** The merchant's order reference reported/verified on completion. */
  routeReference: text("route_reference"),
  verifiedBy: text("verified_by", { enum: ["stripe", "duffel", "hermes"] }),
  /** Shared Payment Token id (network_token); handed only to the instance while authorized. */
  tokenId: text("token_id"),
  completedAt: ts("completed_at"),
  createdAt: createdAt(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("mandates_user_idx").on(t.userId, t.status),
  index("mandates_user_signed_idx").on(t.userId, t.signedAt).where(sql`${t.status} in ('processing', 'requires_action', 'authorized', 'succeeded', 'partially_refunded')`),
  index("mandates_status_idx").on(t.status),
  uniqueIndex("mandates_processor_payment_uq").on(t.processorPaymentId),
  uniqueIndex("mandates_token_uq").on(t.tokenId),
  uniqueIndex("mandates_route_reference_uq").on(t.userId, t.route, t.routeReference).where(sql`${t.routeReference} is not null`),
]);

/** Append-only money journal (DB trigger rejects UPDATE/DELETE). amountMinor is negative for refunds. */
export const ledger = pgTable("ledger", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  mandateId: uuid("mandate_id").references(() => mandates.id),
  kind: text("kind", { enum: ["capture", "refund", "legacy", "purchase"] }).notNull().default("capture"),
  /** v3: the route of a `purchase` row. */
  route: text("route"),
  merchant: text("merchant").notNull(),
  amountMinor: money("amount_minor").notNull(),
  currency: text("currency").notNull(),
  reference: text("reference"),
  createdAt: createdAt(),
}, (t) => [index("ledger_user_idx").on(t.userId, t.createdAt), uniqueIndex("ledger_reference_uq").on(t.kind, t.reference)]);

export const paymentCustomers = pgTable("payment_customers", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  processor: text("processor").notNull(),
  customerId: text("customer_id").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("payment_customers_customer_uq").on(t.processor, t.customerId)]);

/** Saved methods: processor ids + display data only (never PAN/CVV). */
export const paymentMethods = pgTable("payment_methods", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  processor: text("processor").notNull(),
  processorMethodId: text("processor_method_id").notNull(),
  brand: text("brand").notNull(),
  last4: text("last4").notNull(),
  expMonth: integer("exp_month"),
  expYear: integer("exp_year"),
  wallet: text("wallet", { enum: ["apple_pay", "google_pay", "link"] }),
  fingerprint: text("fingerprint"),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: createdAt(),
  removedAt: ts("removed_at"),
}, (t) => [index("payment_methods_user_idx").on(t.userId), uniqueIndex("payment_methods_processor_uq").on(t.processor, t.processorMethodId)]);

export const passkeys = pgTable("passkeys", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  credentialId: text("credential_id").notNull(),
  publicKey: text("public_key").notNull(),
  counter: bigint("counter", { mode: "number" }).notNull().default(0),
  transports: jsonb("transports"),
  name: text("name").notNull(),
  backedUp: boolean("backed_up").notNull().default(false),
  createdAt: createdAt(),
  lastUsedAt: ts("last_used_at"),
}, (t) => [index("passkeys_user_idx").on(t.userId), uniqueIndex("passkeys_credential_uq").on(t.credentialId)]);

/** Processor webhook events already processed (dedupe). */
export const processorEvents = pgTable("processor_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  createdAt: createdAt(),
});
