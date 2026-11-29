// Processor webhooks (docs/PAYMENTS.md D10): signature verified on the raw body, deduped by event id, and never
// trusted for state: we re-fetch the object from the processor and apply it like any other sync.
import { eq } from "drizzle-orm";
import type { Ctx } from "../context";
import { alerts, mandates, paymentCustomers, paymentMethods, processorEvents } from "../db/schema";
import { writeAudit } from "./audit";
import { handleBillingEvent, handleOrgBillingEvent } from "@closed";
import { markRemoved, syncSetup } from "./payment-methods";
import { syncFromIntentId, syncFromTokenId } from "./payments";
import { ProcessorError, type ProcessorEvent } from "./processor";

export async function handleWebhook(ctx: Ctx, raw: Buffer, signature: string | undefined): Promise<{ status: number; body: unknown }> {
  if (!Buffer.isBuffer(raw) || raw.length === 0) return { status: 400, body: { error: { code: "invalid", message: "Empty body" } } };
  let ev: ProcessorEvent;
  try {
    ev = ctx.processor!.parseWebhook(raw, signature);
  } catch {
    ctx.log.warn({ hasSignature: !!signature }, "webhook signature rejected");
    return { status: 400, body: { error: { code: "invalid", message: "Invalid signature" } } };
  }
  const [seen] = await ctx.db.select().from(processorEvents).where(eq(processorEvents.id, ev.id));
  if (seen) return { status: 200, body: { received: true, duplicate: true } };
  try {
    await dispatch(ctx, ev, raw);
  } catch (err) {
    // Transient: let the processor retry (it backs off for up to 3 days); reconciliation also covers it.
    ctx.log.warn({ event: ev.id, type: ev.type, err: err instanceof ProcessorError ? err.message : String(err) }, "webhook processing failed");
    return { status: 500, body: { error: { code: "internal", message: "Retry later" } } };
  }
  await ctx.db.insert(processorEvents).values({ id: ev.id, type: ev.type, createdAt: new Date(ctx.clock.now()) }).onConflictDoNothing();
  return { status: 200, body: { received: true } };
}

/** The PaymentIntent a charge/refund/dispute event refers to (not part of the generic event summary). */
function relatedIntent(raw: Buffer): string | null {
  try {
    const obj = (JSON.parse(raw.toString("utf8")) as { data?: { object?: Record<string, unknown> } }).data?.object ?? {};
    const pi = obj.payment_intent;
    return typeof pi === "string" ? pi : pi && typeof pi === "object" && typeof (pi as { id?: unknown }).id === "string" ? (pi as { id: string }).id : null;
  } catch { return null; }
}

async function userForCustomer(ctx: Ctx, customerId: string | null) {
  if (!customerId) return null;
  const [c] = await ctx.db.select().from(paymentCustomers).where(eq(paymentCustomers.customerId, customerId));
  return c?.userId ?? null;
}

function eventObject(raw: Buffer): Record<string, unknown> {
  try { return (JSON.parse(raw.toString("utf8")) as { data?: { object?: Record<string, unknown> } }).data?.object ?? {}; } catch { return {}; }
}

async function dispatch(ctx: Ctx, ev: ProcessorEvent, raw: Buffer) {
  const t = ev.type;
  // Hermes plans (docs/BILLING.md): subscription + invoice events re-fetch the subscription from the processor.
  if (await handleOrgBillingEvent(ctx, t, ev.objectId)) return; // Vixi AI for Work seat subscriptions
  if (t.startsWith("customer.subscription.") || t.startsWith("invoice.")) {
    await handleBillingEvent(ctx, t, ev.objectId, eventObject(raw));
    return;
  }
  // network_token route: requires_action | active | used | deactivated → re-fetch the token and apply it.
  if (t.startsWith("shared_payment.issued_token.") && ev.objectId) {
    await syncFromTokenId(ctx, ev.objectId, "webhook");
    return;
  }
  if (t.startsWith("payment_intent.") && ev.objectId) {
    await syncFromIntentId(ctx, ev.objectId, ev.metadata.payment_id ?? null, "webhook");
    return;
  }
  if ((t.startsWith("charge.") || t.startsWith("refund.")) && !t.startsWith("charge.dispute.")) {
    const pi = relatedIntent(raw);
    if (pi) await syncFromIntentId(ctx, pi, null, "webhook");
    return;
  }
  if (t === "charge.dispute.created") {
    const pi = relatedIntent(raw);
    const [p] = pi ? await ctx.db.select().from(mandates).where(eq(mandates.processorPaymentId, pi)) : [];
    await ctx.db.insert(alerts).values({ kind: "payment.dispute", severity: "critical", message: `Dispute opened on payment ${p?.id ?? pi ?? "unknown"}`, userId: p?.userId ?? null });
    if (p) await writeAudit(ctx.db, { userId: p.userId, actor: "webhook", action: "payment.dispute", target: p.id });
    return;
  }
  if (t === "setup_intent.succeeded" && ev.objectId) {
    const userId = await userForCustomer(ctx, ev.customerId);
    if (userId) await syncSetup(ctx, userId, ev.objectId, undefined, "webhook").catch((e) => {
      if (!(e instanceof Error && /belongs to another account/.test(e.message))) throw e;
    });
    return;
  }
  if (t === "payment_method.detached" && ev.objectId) {
    const [m] = await ctx.db.select().from(paymentMethods).where(eq(paymentMethods.processorMethodId, ev.objectId));
    if (m && !m.removedAt) await markRemoved(ctx, m, "webhook");
  }
}
