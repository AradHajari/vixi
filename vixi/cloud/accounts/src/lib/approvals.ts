import { and, asc, eq, inArray, isNull, lte, ne, gt } from "drizzle-orm";
import { getDb } from "@/db";
import { approvalActionToken, approvalRequest, auditEvent } from "@/db/schema/app";
import {
  actionCategoryFor,
  BODY_MAX,
  choiceFor,
  clampTtl,
  notificationBody,
  refusalFor,
  statusFor,
  type ApprovalKind,
  type Decision,
  type Risk,
  type Via,
} from "./approval-policy";
import { ApiError } from "./api";
import { randomToken, sha256Hex } from "./crypto";
import { logger } from "./logger";
import { getQuietHours, needsYouCount } from "./notification-state";
import { fanOut, type PushResult } from "./push";
import { interruptionFor } from "./quiet-hours";

/**
 * Phone approvals (vixi/CONTRACT.md "Phone approvals"). An agent posts a request; every registered
 * device gets an actionable notification carrying its own single-use action token; the phone answers
 * from the notification (token) or the app (bearer); the agent long-polls `takeDecisions` and reports
 * how the request ended on its side with `settleApproval`. Every step writes an audit event.
 */

export type ApprovalRow = typeof approvalRequest.$inferSelect;

/** The calling agent: the user's cloud instance, or a desktop-local agent signed in as the user. */
export interface ApprovalAgent {
  kind: "cloud" | "desktop";
  ref: string;
  label: string;
  userId: string;
}

export interface NewApproval {
  requestId: string;
  kind: ApprovalKind;
  title: string;
  body: string;
  detail?: string | undefined;
  choices?: string[] | undefined;
  risk: Risk;
  complete: boolean;
  ttlSeconds?: number | undefined;
  url?: string | undefined;
}

/** What the phone sees: never the action tokens or the agent's internal ids. */
export interface ApprovalView {
  id: string;
  kind: ApprovalKind;
  title: string;
  body: string;
  detail: string | null;
  choices: string[] | null;
  risk: Risk;
  complete: boolean;
  agent: { kind: string; label: string };
  url: string | null;
  status: string;
  createdAt: string;
  expiresAt: string;
}

export function viewOf(row: ApprovalRow): ApprovalView {
  return {
    id: row.id,
    kind: row.kind as ApprovalKind,
    title: row.title,
    body: row.body,
    detail: row.detail,
    choices: row.choices ?? null,
    risk: row.risk as Risk,
    complete: row.complete,
    agent: { kind: row.agentKind, label: row.agentLabel },
    url: row.url,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

// ---------------------------------------------------------------- waking long polls

type Wake = () => void;
const waiters = new Map<string, Set<Wake>>();

function wakeAgent(ref: string): void {
  for (const wake of waiters.get(ref) ?? []) wake();
}

/** Resolves after `ms`, or earlier when a decision for `ref` lands in this process. */
function waitForWake(ref: string, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const set = waiters.get(ref) ?? new Set<Wake>();
    waiters.set(ref, set);
    const done = () => {
      clearTimeout(timer);
      set.delete(done);
      if (set.size === 0) waiters.delete(ref);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    set.add(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

// ---------------------------------------------------------------- audit

async function audit(userId: string, action: string, data: Record<string, unknown>): Promise<void> {
  await getDb().insert(auditEvent).values({ userId, action, data });
}

// ---------------------------------------------------------------- create

/**
 * Store the request and notify every device. Idempotent per (agent, requestId): a retry returns the
 * stored request without notifying again.
 */
export async function createApproval(agent: ApprovalAgent, input: NewApproval): Promise<{ approval: ApprovalRow; push: PushResult | null }> {
  const db = getDb();
  const expiresAt = new Date(Date.now() + clampTtl(input.ttlSeconds) * 1000);
  const body = input.body.slice(0, BODY_MAX);
  const inserted = await db
    .insert(approvalRequest)
    .values({
      userId: agent.userId,
      agentKind: agent.kind,
      agentRef: agent.ref,
      agentLabel: agent.label,
      requestId: input.requestId,
      kind: input.kind,
      title: input.title,
      body,
      detail: input.detail ?? null,
      choices: input.choices?.length ? input.choices : null,
      risk: input.risk,
      complete: input.complete && body.length === input.body.length,
      url: input.url ?? null,
      expiresAt,
    })
    .onConflictDoNothing({ target: [approvalRequest.userId, approvalRequest.agentRef, approvalRequest.requestId] })
    .returning();
  const row = inserted[0];
  if (!row) {
    const existing = await db
      .select()
      .from(approvalRequest)
      .where(and(eq(approvalRequest.userId, agent.userId), eq(approvalRequest.agentRef, agent.ref), eq(approvalRequest.requestId, input.requestId)))
      .limit(1);
    if (!existing[0]) throw new Error("approval upsert returned nothing");
    return { approval: existing[0], push: null };
  }
  await audit(agent.userId, "approval.requested", {
    approvalId: row.id,
    kind: row.kind,
    risk: row.risk,
    agent: agent.kind,
    agentLabel: agent.label,
  });
  const push = await notifyNew(row);
  return { approval: row, push };
}

async function notifyNew(row: ApprovalRow): Promise<PushResult> {
  const [quiet, badge] = await Promise.all([getQuietHours(row.userId), needsYouCount(row.userId)]);
  const shape = { kind: row.kind as ApprovalKind, risk: row.risk as Risk, complete: row.complete, body: row.body };
  const outbox = {
    title: row.title,
    body: notificationBody(row.agentLabel, shape),
    category: row.kind === "question" ? "question" : "approval",
    url: row.url ?? undefined,
  };
  const common = {
    ...outbox,
    actionCategory: actionCategoryFor(shape),
    interruption: interruptionFor(true, new Date(), quiet),
    badge,
    collapseId: `approval-${row.id}`,
    threadId: "vixi-approvals",
    expiresAt: row.expiresAt,
  };
  return fanOut(row.userId, outbox, async (device) => {
    const token = randomToken("vat_", 24);
    await getDb().insert(approvalActionToken).values({ tokenHash: sha256Hex(token), approvalId: row.id, deviceId: device.id });
    return {
      ...common,
      data: {
        vixi: "approval",
        approvalId: row.id,
        actionToken: token,
        kind: row.kind,
        risk: row.risk,
        expiresAt: row.expiresAt.toISOString(),
      },
    };
  });
}

/** Tell every device an approval closed: the app withdraws its notification and the badge drops. */
async function notifyClosed(row: ApprovalRow): Promise<void> {
  const badge = await needsYouCount(row.userId);
  const payload = {
    title: row.title,
    body: "closed",
    category: "approval_closed",
    silent: true,
    badge,
    data: { vixi: "approval_closed", approvalId: row.id },
  };
  try {
    await fanOut(row.userId, payload, () => payload);
  } catch (err) {
    logger.warn({ err, approval: row.id }, "approvals: close notification failed");
  }
}

// ---------------------------------------------------------------- the phone

/** Pending requests become `expired` once their time is up (lazily, on every read). */
async function expireDue(userId: string): Promise<void> {
  const expired = await getDb()
    .update(approvalRequest)
    .set({ status: "expired", resolvedAt: new Date() })
    .where(and(eq(approvalRequest.userId, userId), eq(approvalRequest.status, "pending"), lte(approvalRequest.expiresAt, new Date())))
    .returning({ id: approvalRequest.id });
  if (expired.length) {
    await getDb().delete(approvalActionToken).where(inArray(approvalActionToken.approvalId, expired.map((r) => r.id)));
  }
}

export async function listPending(userId: string): Promise<ApprovalView[]> {
  await expireDue(userId);
  const rows = await getDb()
    .select()
    .from(approvalRequest)
    .where(and(eq(approvalRequest.userId, userId), eq(approvalRequest.status, "pending"), gt(approvalRequest.expiresAt, new Date())))
    .orderBy(asc(approvalRequest.createdAt));
  return rows.map(viewOf);
}

export async function getForUser(userId: string, id: string): Promise<ApprovalView | null> {
  await expireDue(userId);
  const rows = await getDb()
    .select()
    .from(approvalRequest)
    .where(and(eq(approvalRequest.id, id), eq(approvalRequest.userId, userId)))
    .limit(1);
  return rows[0] ? viewOf(rows[0]) : null;
}

export type ResolveAuth = { kind: "user"; userId: string } | { kind: "token"; token: string };

export interface ResolveInput {
  id: string;
  decision: Decision;
  text?: string | undefined;
  confirmed?: boolean | undefined;
  auth: ResolveAuth;
}

/** The single-use action token for `approvalId`, spent now; its device, or an error. */
async function spendActionToken(approvalId: string, token: string): Promise<{ deviceId: string | null }> {
  const spent = await getDb()
    .update(approvalActionToken)
    .set({ usedAt: new Date() })
    .where(and(eq(approvalActionToken.tokenHash, sha256Hex(token)), eq(approvalActionToken.approvalId, approvalId), isNull(approvalActionToken.usedAt)))
    .returning({ deviceId: approvalActionToken.deviceId });
  const row = spent[0];
  if (!row) throw new ApiError(401, "invalid_action_token", "This notification can no longer answer. Open Vixi.");
  return row;
}

/**
 * Answer a pending request from the phone. A notification action presents its device's action token
 * (spent even when the answer is then refused, so a token never answers twice); the app presents the
 * user's bearer. The first answer wins; a later one gets 409, an expired request 410.
 */
export async function resolveApproval(input: ResolveInput): Promise<ApprovalView> {
  const db = getDb();
  const found = await db.select().from(approvalRequest).where(eq(approvalRequest.id, input.id)).limit(1);
  const row = found[0];
  if (!row || (input.auth.kind === "user" && row.userId !== input.auth.userId)) {
    if (input.auth.kind === "token") throw new ApiError(401, "invalid_action_token", "This notification can no longer answer. Open Vixi.");
    throw new ApiError(404, "not_found", "No such request.");
  }
  const via: Via = input.auth.kind === "token" ? "notification" : "app";
  const deviceId = input.auth.kind === "token" ? (await spendActionToken(row.id, input.auth.token)).deviceId : null;
  if (row.status !== "pending") throw new ApiError(409, "already_resolved", "This was already answered.");
  if (row.expiresAt.getTime() <= Date.now()) {
    await expireDue(row.userId);
    throw new ApiError(410, "expired", "This request expired.");
  }
  const shape = { kind: row.kind as ApprovalKind, risk: row.risk as Risk, complete: row.complete, body: row.body };
  const refusal = refusalFor(shape, input.decision, via, input.confirmed === true, input.text);
  if (refusal) throw new ApiError(refusal.code === "invalid_decision" ? 400 : 403, refusal.code, refusal.message);
  const choice = choiceFor(shape.kind, input.decision);
  if (!choice) throw new ApiError(400, "invalid_decision", "Unknown decision.");
  const updated = await db
    .update(approvalRequest)
    .set({
      status: statusFor(choice),
      choice,
      replyText: choice === "reply" ? (input.text ?? "").trim() : null,
      decidedVia: via,
      decidedDeviceId: deviceId,
      resolvedAt: new Date(),
    })
    .where(and(eq(approvalRequest.id, row.id), eq(approvalRequest.status, "pending")))
    .returning();
  const done = updated[0];
  if (!done) throw new ApiError(409, "already_resolved", "This was already answered.");
  await db.delete(approvalActionToken).where(eq(approvalActionToken.approvalId, row.id));
  await audit(row.userId, "approval.resolved", {
    approvalId: row.id,
    kind: row.kind,
    choice,
    via,
    deviceId,
    risk: row.risk,
    agent: row.agentKind,
  });
  wakeAgent(row.agentRef);
  await notifyClosed(done);
  return viewOf(done);
}

// ---------------------------------------------------------------- the agent

export interface DecisionView {
  id: string;
  requestId: string;
  kind: ApprovalKind;
  choice: "once" | "deny" | "reply" | "skip";
  text: string | null;
}

async function claimDecisions(agent: ApprovalAgent): Promise<DecisionView[]> {
  const rows = await getDb()
    .update(approvalRequest)
    .set({ deliveredAt: new Date() })
    .where(
      and(
        eq(approvalRequest.userId, agent.userId),
        eq(approvalRequest.agentRef, agent.ref),
        inArray(approvalRequest.status, ["approved", "denied", "answered"]),
        isNull(approvalRequest.deliveredAt),
      ),
    )
    .returning();
  return rows.map((r) => ({
    id: r.id,
    requestId: r.requestId,
    kind: r.kind as ApprovalKind,
    choice: r.choice as DecisionView["choice"],
    text: r.replyText,
  }));
}

/**
 * Decisions for this agent not yet handed over, waiting up to `waitMs` for one (long poll). Each
 * decision is handed over once. Another accounts process may record the answer, so the wait also
 * re-reads the database every second.
 */
export async function takeDecisions(agent: ApprovalAgent, waitMs: number, signal?: AbortSignal): Promise<DecisionView[]> {
  const end = Date.now() + waitMs;
  for (;;) {
    const decisions = await claimDecisions(agent);
    const left = end - Date.now();
    if (decisions.length || left <= 0 || signal?.aborted) return decisions;
    await waitForWake(agent.ref, Math.min(1000, left), signal);
  }
}

export const SETTLE_OUTCOMES = ["applied", "resolved_elsewhere", "timeout", "cancelled", "stale", "error"] as const;
export type SettleOutcome = (typeof SETTLE_OUTCOMES)[number];

/**
 * The agent reports how the request ended on its side. A request still pending was answered on the
 * agent itself (the desktop, the web app) or ran out: it closes now and the phones withdraw it.
 */
export async function settleApproval(agent: ApprovalAgent, id: string, outcome: SettleOutcome): Promise<ApprovalView> {
  const db = getDb();
  const mine = and(eq(approvalRequest.id, id), eq(approvalRequest.userId, agent.userId), eq(approvalRequest.agentRef, agent.ref));
  const found = await db.select().from(approvalRequest).where(mine).limit(1);
  if (!found[0]) throw new ApiError(404, "not_found", "No such request.");
  const closed = await db
    .update(approvalRequest)
    .set({ status: outcome === "timeout" ? "expired" : "settled", outcome, resolvedAt: new Date() })
    .where(and(mine, eq(approvalRequest.status, "pending")))
    .returning();
  let row = closed[0];
  if (row) {
    await db.delete(approvalActionToken).where(eq(approvalActionToken.approvalId, id));
    await notifyClosed(row);
  } else {
    const reported = await db
      .update(approvalRequest)
      .set({ outcome })
      .where(and(mine, ne(approvalRequest.status, "pending")))
      .returning();
    row = reported[0] ?? found[0];
  }
  await audit(agent.userId, "approval.settled", { approvalId: id, outcome, status: row.status, agent: agent.kind });
  return viewOf(row);
}
