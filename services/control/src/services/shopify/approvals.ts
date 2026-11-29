// Approvals for store changes (docs/SHOPIFY.md "approvals.ts"). `requestApproval` writes a pending card, tells every client, then polls
// the row (750 ms) until it is decided, expired or cancelled (store disconnected). `decideApproval` is the only writer of a decision.
import type { ShopifyApproval } from "@hermes/protocol";
import { and, desc, eq, gt, lt } from "drizzle-orm";
import type { Ctx } from "../../context";
import { shopifyApprovals, shopifyStores } from "../../db/schema";
import { conflict, notFound } from "../../lib/errors";
import { writeAudit } from "../audit";
import { notifyUser } from "../notify";
import type { ClientIdentity, MutationClassification, ShopBinding } from "./types";

export const APPROVAL_POLL_MS = 750;
export const APPROVAL_TIMEOUT_MS = 280_000;

export interface ApprovalTiming { pollMs: number; timeoutMs: number; sleep: (ms: number) => Promise<void> }
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let timing: ApprovalTiming = { pollMs: APPROVAL_POLL_MS, timeoutMs: APPROVAL_TIMEOUT_MS, sleep: realSleep };
/** Test hook: shorter timeout / injected sleep. Pass null to restore the defaults. */
export function setApprovalTiming(t: Partial<ApprovalTiming> | null) {
  timing = { pollMs: APPROVAL_POLL_MS, timeoutMs: APPROVAL_TIMEOUT_MS, sleep: realSleep, ...(t ?? {}) };
}

type Row = typeof shopifyApprovals.$inferSelect;

export function toApproval(r: Row, shop: string): ShopifyApproval {
  return {
    id: r.id, storeId: r.storeId, shop, client: { kind: r.clientKind, label: r.clientLabel }, title: r.title, risk: r.risk, reason: r.reason,
    details: Array.isArray(r.details) ? (r.details as string[]) : [], status: r.status,
    createdAt: r.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null,
  };
}

async function shopOf(ctx: Ctx, storeId: string): Promise<string> {
  const [s] = await ctx.db.select({ shop: shopifyStores.shop }).from(shopifyStores).where(eq(shopifyStores.id, storeId));
  return s?.shop ?? "";
}

export type ApprovalOutcome = "approved" | "denied" | "timeout" | "unavailable";

/** Inserts the card and waits for the decision. Never throws for a normal outcome; the caller maps the outcome to a tool error. */
export async function requestApproval(ctx: Ctx, b: ShopBinding, client: ClientIdentity, cls: MutationClassification, reason: string): Promise<{ outcome: ApprovalOutcome; approvalId: string }> {
  const now = ctx.clock.now();
  const [row] = await ctx.db.insert(shopifyApprovals).values({
    userId: b.userId, storeId: b.storeId, clientKind: client.kind, clientLabel: client.label, title: cls.title, risk: cls.risk,
    reason, details: cls.details, status: "pending", createdAt: new Date(now), expiresAt: new Date(now + timing.timeoutMs),
  }).returning();
  const card = toApproval(row!, b.shop);
  await ctx.events.event(b.userId, "shopify_approval", card);
  await notifyUser(ctx, b.userId, {
    kind: "shopify_approval", subject: `${client.label} wants to: ${cls.title}`.slice(0, 160),
    text: `${client.label} is asking to change ${b.shop}: ${cls.title}. Reason: ${reason}. Open Vixi AI to approve or deny.`,
    url: `${ctx.env.HERMES_WEB_URL.replace(/\/$/, "")}/app/connections`, data: { approvalId: row!.id, storeId: b.storeId },
  }).catch(() => {});

  for (;;) {
    const [cur] = await ctx.db.select().from(shopifyApprovals).where(eq(shopifyApprovals.id, row!.id));
    if (!cur) return { outcome: "unavailable", approvalId: row!.id };
    if (cur.status === "approved") return { outcome: "approved", approvalId: cur.id };
    if (cur.status === "denied") return { outcome: "denied", approvalId: cur.id };
    if (cur.status === "cancelled") return { outcome: "unavailable", approvalId: cur.id };
    if (cur.status === "expired") return { outcome: "timeout", approvalId: cur.id };
    if (ctx.clock.now() >= cur.expiresAt.getTime()) {
      const [exp] = await ctx.db.update(shopifyApprovals).set({ status: "expired", decidedAt: new Date(ctx.clock.now()), decidedBy: "system:timeout" })
        .where(and(eq(shopifyApprovals.id, cur.id), eq(shopifyApprovals.status, "pending"))).returning();
      if (exp) { await ctx.events.event(b.userId, "shopify_approval", toApproval(exp, b.shop)); return { outcome: "timeout", approvalId: cur.id }; }
      continue; // decided in the meantime: read the final status
    }
    await timing.sleep(timing.pollMs);
  }
}

/** Approve or deny a pending card. 404 for another user's card, 409 when it is no longer pending. */
export async function decideApproval(ctx: Ctx, userId: string, approvalId: string, approve: boolean, deviceId: string): Promise<ShopifyApproval> {
  if (!/^[0-9a-f-]{36}$/i.test(approvalId)) throw notFound("Unknown approval");
  const now = new Date(ctx.clock.now());
  const [done] = await ctx.db.update(shopifyApprovals)
    .set({ status: approve ? "approved" : "denied", decidedAt: now, decidedBy: `user:${deviceId}` })
    .where(and(eq(shopifyApprovals.id, approvalId), eq(shopifyApprovals.userId, userId), eq(shopifyApprovals.status, "pending"), gt(shopifyApprovals.expiresAt, now)))
    .returning();
  if (!done) {
    const [cur] = await ctx.db.select().from(shopifyApprovals).where(and(eq(shopifyApprovals.id, approvalId), eq(shopifyApprovals.userId, userId)));
    if (!cur) throw notFound("Unknown approval");
    if (cur.status === "pending") {
      // Past its deadline and nobody noticed yet: close it so the card disappears everywhere.
      const [exp] = await ctx.db.update(shopifyApprovals).set({ status: "expired", decidedAt: now, decidedBy: "system:timeout" })
        .where(and(eq(shopifyApprovals.id, cur.id), eq(shopifyApprovals.status, "pending"))).returning();
      if (exp) await ctx.events.event(userId, "shopify_approval", toApproval(exp, await shopOf(ctx, cur.storeId)));
      throw conflict("This approval has expired");
    }
    throw conflict(`This approval is already ${cur.status}`);
  }
  const card = toApproval(done, await shopOf(ctx, done.storeId));
  await writeAudit(ctx.db, {
    userId, actor: `user:${deviceId}`, action: approve ? "shopify.approval.approve" : "shopify.approval.deny", target: done.id,
    meta: { storeId: done.storeId, shop: card.shop, title: done.title, risk: done.risk, client: done.clientKind },
  });
  await ctx.events.event(userId, "shopify_approval", card);
  return card;
}

/** `GET /v1/shopify/approvals?status=`: pending cards past their deadline are expired first so stale cards never show. */
export async function listApprovals(ctx: Ctx, userId: string, status?: ShopifyApproval["status"], limit = 100): Promise<ShopifyApproval[]> {
  const now = new Date(ctx.clock.now());
  await ctx.db.update(shopifyApprovals).set({ status: "expired", decidedAt: now, decidedBy: "system:timeout" })
    .where(and(eq(shopifyApprovals.userId, userId), eq(shopifyApprovals.status, "pending"), lt(shopifyApprovals.expiresAt, now)));
  const rows = await ctx.db.select({ a: shopifyApprovals, shop: shopifyStores.shop }).from(shopifyApprovals)
    .innerJoin(shopifyStores, eq(shopifyStores.id, shopifyApprovals.storeId))
    .where(status ? and(eq(shopifyApprovals.userId, userId), eq(shopifyApprovals.status, status)) : eq(shopifyApprovals.userId, userId))
    .orderBy(desc(shopifyApprovals.createdAt)).limit(Math.min(limit, 200));
  return rows.map((r) => toApproval(r.a, r.shop));
}
