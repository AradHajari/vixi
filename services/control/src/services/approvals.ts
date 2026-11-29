// Approvals service (CONTRACT §1.4, §2; ENTERPRISE §6.5): created by policy evaluate, routed to the requester (or, for
// an AI teammate, its owner), delivered by email + push + the realtime channel, expiring (default 24 h), decided on
// the web. Money actions need a passkey assertion (same verifier as payments). Every decision is audited.
import { APPROVAL_TTL_HOURS, PAYMENT_SIG_SKEW_S, approvalProofString, hasPermission, type ApprovalDto, type DecideBody, type Role } from "@hermes/protocol";
import type { z } from "zod";
import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { createHash } from "node:crypto";
import { and, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { Ctx } from "../context";
import { agents, approvals, passkeys, users } from "../db/schema";
import { conflict, forbidden, HttpError, notFound } from "../lib/errors";
import { writeAudit } from "./audit";
import { notifyUser, workUrl } from "./notify";
import { rpId, verifyPaymentKeySignature, verifyPaymentPasskey } from "./passkeys";
import { redisKey } from "../lib/redis";

export type ApprovalRow = typeof approvals.$inferSelect;
const CHALLENGE_TTL_S = 300;

export type People = Map<string, { name: string; kind: string }>;
/** The DTO; `people` (from `peopleFor`) supplies requester / on-behalf-of names. */
export const approvalDto = (a: ApprovalRow, people: People = new Map()): ApprovalDto => {
  const req = people.get(a.requesterId);
  return {
    id: a.id, orgId: a.orgId, requesterId: a.requesterId, approverId: a.approverId, onBehalfOf: a.onBehalfOf, runRef: a.runRef,
    tool: a.tool, argsPreview: a.argsPreview, risk: a.risk, tainted: a.tainted, reason: a.reason, status: a.status, channel: a.channel,
    note: a.note, decidedBy: a.decidedBy, requiresPasskey: a.requiresPasskey, decidedAt: a.decidedAt?.toISOString() ?? null,
    expiresAt: a.expiresAt.toISOString(), createdAt: a.createdAt.toISOString(),
    requesterName: req?.name ?? "Someone", requesterKind: req?.kind === "agent" ? "agent" : "person",
    onBehalfOfName: a.onBehalfOf ? people.get(a.onBehalfOf)?.name ?? null : null,
  };
};
/** Names and kinds of everyone the approvals mention (requesters and on-behalf-of people), in one query. */
export async function peopleFor(ctx: Ctx, rows: ApprovalRow[]): Promise<People> {
  const ids = [...new Set(rows.flatMap((a) => [a.requesterId, a.onBehalfOf].filter((x): x is string => !!x)))];
  if (!ids.length) return new Map();
  const us = await ctx.db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, ids));
  return new Map(us.map((u) => [u.id, { name: u.name, kind: u.kind }]));
}
export async function approvalDtos(ctx: Ctx, rows: ApprovalRow[]): Promise<ApprovalDto[]> {
  const people = await peopleFor(ctx, rows);
  return rows.map((a) => approvalDto(a, people));
}
const oneDto = async (ctx: Ctx, a: ApprovalRow) => (await approvalDtos(ctx, [a]))[0]!;

export interface NewApproval {
  orgId: string; requesterId: string; onBehalfOf?: string | null; runRef: Record<string, unknown>; tool: string;
  argsPreview: Record<string, unknown>; risk: ApprovalRow["risk"]; tainted: boolean; reason: string; requiresPasskey: boolean;
  ttlHours?: number; channel?: string;
  /** Workflow approval nodes name their approver (owner, team lead…); default: the agent's owner or the requester. */
  approverId?: string;
}

/** Called after an approval is decided or expires (workflow runs waiting on it resume). Errors are logged. */
export type ApprovalListener = (ctx: Ctx, a: ApprovalRow) => Promise<void> | void;
const listeners: ApprovalListener[] = [];
export function onApprovalSettled(fn: ApprovalListener) { if (!listeners.includes(fn)) listeners.push(fn); }
async function settled(ctx: Ctx, a: ApprovalRow) {
  for (const fn of listeners) { try { await fn(ctx, a); } catch (err) { ctx.log.warn({ err: String(err), approvalId: a.id }, "approval listener failed"); } }
}

/** Who decides: an agent's owner, otherwise the requester themselves. */
export async function approverFor(ctx: Ctx, requesterId: string): Promise<string> {
  const [a] = await ctx.db.select({ ownerId: agents.ownerId }).from(agents).where(eq(agents.userId, requesterId));
  return a?.ownerId ?? requesterId;
}

/** Creates (or reuses an identical pending) approval and notifies the approver. */
export async function createApproval(ctx: Ctx, n: NewApproval): Promise<ApprovalRow> {
  const now = new Date(ctx.clock.now());
  const sessionId = (n.runRef.sessionId as string | null | undefined) ?? null;
  const [dupe] = await ctx.db.select().from(approvals).where(and(
    eq(approvals.requesterId, n.requesterId), eq(approvals.tool, n.tool), eq(approvals.status, "pending"),
    sql`${approvals.argsPreview} = ${JSON.stringify(n.argsPreview)}::jsonb`,
    sessionId ? sql`${approvals.runRef}->>'sessionId' = ${sessionId}` : sql`${approvals.runRef}->>'sessionId' is null`,
    gt(approvals.expiresAt, now),
  )).limit(1);
  if (dupe) return dupe;
  const approverId = n.approverId ?? await approverFor(ctx, n.requesterId);
  const ttl = Math.max(1, n.ttlHours ?? APPROVAL_TTL_HOURS);
  const [row] = await ctx.db.insert(approvals).values({
    orgId: n.orgId, requesterId: n.requesterId, approverId, onBehalfOf: n.onBehalfOf ?? null, runRef: n.runRef, tool: n.tool,
    argsPreview: n.argsPreview, risk: n.risk, tainted: n.tainted, reason: n.reason, requiresPasskey: n.requiresPasskey,
    channel: n.channel ?? "web", expiresAt: new Date(now.getTime() + ttl * 3600_000), createdAt: now,
  }).returning();
  const a = row!;
  await writeAudit(ctx.db, {
    userId: n.requesterId, orgId: n.orgId, actor: `user:${n.requesterId}`, action: "approval.request", target: a.id, onBehalfOf: a.onBehalfOf,
    meta: { tool: a.tool, risk: a.risk, tainted: a.tainted, approverId, requiresPasskey: a.requiresPasskey },
  });
  await deliver(ctx, a);
  return a;
}

async function deliver(ctx: Ctx, a: ApprovalRow) {
  if (!a.approverId) return;
  const dto = await oneDto(ctx, a);
  const who = dto.requesterName === "Someone" ? "Someone" : dto.requesterKind === "agent" ? `${dto.requesterName} (AI teammate)` : dto.requesterName;
  const url = workUrl(ctx, `approvals?id=${a.id}`);
  const why = a.reason ? ` ${a.reason}` : "";
  await ctx.events.event(a.approverId, "approval", { kind: "org_approval", approval: dto, url });
  await notifyUser(ctx, a.approverId, {
    kind: "approval", subject: `${who} needs your approval: ${a.tool}`,
    text: `${who} wants to run ${a.tool} (risk ${a.risk.score} of 3).${why}${a.requiresPasskey ? " Approving needs your passkey." : ""} It expires ${a.expiresAt.toISOString()}.`,
    url, data: { approvalId: a.id }, slack: true,
  });
}

/** Lazily expires a pending approval past its deadline. */
async function expireIfDue(ctx: Ctx, a: ApprovalRow): Promise<ApprovalRow> {
  if (a.status !== "pending" || a.expiresAt.getTime() > ctx.clock.now()) return a;
  const [r] = await ctx.db.update(approvals).set({ status: "expired", decidedAt: new Date(ctx.clock.now()) })
    .where(and(eq(approvals.id, a.id), eq(approvals.status, "pending"))).returning();
  if (r) {
    await writeAudit(ctx.db, { userId: r.requesterId, orgId: r.orgId, actor: "system", action: "approval.expire", target: r.id, onBehalfOf: r.onBehalfOf, meta: { tool: r.tool } });
    await settled(ctx, r);
  }
  return r ?? a;
}

/** Expiry job: every pending approval past its deadline. */
export async function expireApprovals(ctx: Ctx): Promise<number> {
  const due = await ctx.db.select().from(approvals).where(and(eq(approvals.status, "pending"), lt(approvals.expiresAt, new Date(ctx.clock.now()))));
  for (const a of due) await expireIfDue(ctx, a);
  return due.length;
}

/** The instance's poll: only the requester's own approvals. */
export async function approvalStatusFor(ctx: Ctx, requesterId: string, id: string): Promise<{ status: ApprovalRow["status"]; note?: string }> {
  const [a] = await ctx.db.select().from(approvals).where(and(eq(approvals.id, id), eq(approvals.requesterId, requesterId)));
  if (!a) throw notFound("Approval not found");
  const r = await expireIfDue(ctx, a);
  return { status: r.status, ...(r.note ? { note: r.note } : {}) };
}

export interface Caller { userId: string; deviceId: string; orgId: string; role: Role }
const canSeeAll = (c: Caller) => hasPermission(c.role, "policy.manage");

export async function listApprovals(ctx: Ctx, c: Caller, q: { status?: string; all?: boolean; limit?: number }) {
  const conds: SQL[] = [eq(approvals.orgId, c.orgId)];
  if (q.status) conds.push(eq(approvals.status, q.status as ApprovalRow["status"]));
  if (!(q.all && canSeeAll(c))) conds.push(or(eq(approvals.approverId, c.userId), eq(approvals.requesterId, c.userId))!);
  await expireApprovals(ctx);
  const rows = await ctx.db.select().from(approvals).where(and(...conds)).orderBy(desc(approvals.createdAt)).limit(Math.min(q.limit ?? 100, 500));
  return approvalDtos(ctx, rows);
}

async function loadForDecision(ctx: Ctx, c: Caller, id: string): Promise<ApprovalRow> {
  const [a] = await ctx.db.select().from(approvals).where(and(eq(approvals.id, id), eq(approvals.orgId, c.orgId)));
  if (!a) throw notFound("Approval not found");
  // The approver decides; admins with policy.manage are the fallback approvers.
  if (a.approverId !== c.userId && !canSeeAll(c)) throw forbidden("This approval is routed to someone else");
  return a;
}

/** WebAuthn options for approving a money action (challenge kept 5 min in Redis). */
export async function approvalPasskeyOptions(ctx: Ctx, c: Caller, id: string) {
  const a = await loadForDecision(ctx, c, id);
  if (a.status !== "pending") throw conflict(`This approval is already ${a.status}`);
  const rows = await ctx.db.select().from(passkeys).where(eq(passkeys.userId, c.userId));
  if (!rows.length) throw new HttpError(409, "conflict", "Add a passkey first to approve money actions in the browser.");
  const opts = await generateAuthenticationOptions({
    rpID: rpId(ctx), userVerification: "required", timeout: 120_000,
    allowCredentials: rows.map((r) => ({ id: r.credentialId, transports: (r.transports as string[] | null) ?? undefined })),
  });
  await ctx.redis.set(redisKey("approval", "pk", a.id, c.userId), opts.challenge, "EX", CHALLENGE_TTL_S);
  return opts;
}

type DecideInput = z.infer<typeof DecideBody>;
const SIG_REPLAY_TTL_S = 2 * PAYMENT_SIG_SKEW_S + 60;

/**
 * Money approvals need proof of presence: a passkey assertion (web) or the calling phone's payment key signing
 * `approval:v1:<id>:<userId>:approve:<ts>` (|now − ts| ≤ 120 s, each signature used once). Returns how it was proven.
 */
async function proveMoneyApproval(ctx: Ctx, c: Caller, a: ApprovalRow, proof: DecideInput["proof"]): Promise<"passkey" | "device"> {
  const fail = async (action: string, reason: string, message = "Approving a money action needs your passkey or this phone's payment key.") => {
    await writeAudit(ctx.db, { userId: c.userId, orgId: a.orgId, actor: `device:${c.deviceId}`, action, target: a.id, onBehalfOf: a.onBehalfOf, meta: { tool: a.tool, reason } });
    return new HttpError(403, "reauth_required", message);
  };
  if (proof?.kind === "device") {
    if (Math.abs(ctx.clock.now() / 1000 - proof.ts) > PAYMENT_SIG_SKEW_S) throw await fail("approval.device_failed", "stale_timestamp", "Approval timestamp out of range — check this device's clock.");
    const bad = await verifyPaymentKeySignature(ctx, c.userId, c.deviceId, approvalProofString(a.id, c.userId, proof.ts), proof.sig);
    if (bad) throw await fail("approval.device_failed", bad);
    // Single use: a signature is accepted once, even if the decision itself fails afterwards.
    const key = redisKey("approval", "sig", createHash("sha256").update(proof.sig).digest("hex"));
    if ((await ctx.redis.set(key, a.id, "EX", SIG_REPLAY_TTL_S, "NX")) !== "OK") throw await fail("approval.device_failed", "replayed");
    return "device";
  }
  const challenge = proof?.kind === "passkey" ? await ctx.redis.getdel(redisKey("approval", "pk", a.id, c.userId)) : null;
  const ok = challenge && proof?.kind === "passkey" ? await verifyPaymentPasskey(ctx, c.userId, proof.response, challenge).catch(() => null) : null;
  if (!ok) throw await fail("approval.passkey_failed", proof ? "bad_passkey" : "missing_proof");
  return "passkey";
}

export async function decideApproval(ctx: Ctx, c: Caller, id: string, b: DecideInput) {
  let a = await loadForDecision(ctx, c, id);
  a = await expireIfDue(ctx, a);
  if (a.status !== "pending") throw conflict(`This approval is already ${a.status}`);
  const via: "passkey" | "device" | "web" = b.approve && a.requiresPasskey ? await proveMoneyApproval(ctx, c, a, b.proof) : "web";
  const now = new Date(ctx.clock.now());
  const [r] = await ctx.db.update(approvals).set({
    status: b.approve ? "approved" : "denied", note: b.note?.trim() || null, decidedBy: c.userId, decidedAt: now,
  }).where(and(eq(approvals.id, a.id), eq(approvals.status, "pending"))).returning();
  if (!r) throw conflict("This approval was decided a moment ago");
  await writeAudit(ctx.db, {
    userId: c.userId, orgId: r.orgId, actor: `device:${c.deviceId}`, action: b.approve ? "approval.approve" : "approval.deny", target: r.id,
    onBehalfOf: r.onBehalfOf, meta: { tool: r.tool, requesterId: r.requesterId, risk: r.risk, via, note: r.note, fallback: r.approverId !== c.userId, ...(via === "device" ? { deviceId: c.deviceId } : {}) },
  });
  const dto = await oneDto(ctx, r);
  await ctx.events.event(r.requesterId, "approval", { kind: "org_approval_decided", approval: dto });
  await settled(ctx, r);
  return dto;
}
