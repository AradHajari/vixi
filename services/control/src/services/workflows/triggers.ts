// Workflow triggers (ENTERPRISE §2.6, CONTRACT §2/§4): schedule (BullMQ job schedulers), webhook
// (POST /hooks/w/:workflowId/:secret, optional HMAC), email (onInboundEmail, called by the mailbox integration),
// Slack (onSlackEvent, called by the Slack app) and app events (emit). Each delivery has a trigger key so a redelivery
// never starts a second run; a per-workflow rate guard and an event depth limit stop trigger loops.
import { createHash, createHmac } from "node:crypto";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, orgDomains, workflowRuns, workflows } from "../../db/schema";
import { safeEqual } from "../../lib/crypto";
import { HttpError, notFound } from "../../lib/errors";
import { writeAudit } from "../audit";
import { wdeps } from "./deps";
import { MAX_EVENT_DEPTH, MAX_RUNS_PER_MINUTE, startRun, type StartResult } from "./engine";
import { hookSecretMatches, type WorkflowRow } from "./store";

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 32);

async function throttled(ctx: Ctx, w: WorkflowRow): Promise<boolean> {
  const [r] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(workflowRuns)
    .where(and(eq(workflowRuns.workflowId, w.id), gte(workflowRuns.createdAt, new Date(ctx.clock.now() - 60_000))));
  if ((r?.n ?? 0) < MAX_RUNS_PER_MINUTE) return false;
  await writeAudit(ctx.db, { orgId: w.orgId, actor: "system:workflows", action: "workflow.trigger.throttled", target: w.id, meta: { perMinute: MAX_RUNS_PER_MINUTE } });
  return true;
}

async function fire(ctx: Ctx, w: WorkflowRow, payload: Record<string, unknown>, key: string, o: { tainted?: boolean; triggeredBy?: string | null; actor: string }): Promise<StartResult | null> {
  if (w.status !== "active") return null;
  if (await throttled(ctx, w)) return null;
  return startRun(ctx, w, { payload, mode: "live", triggerKey: key, tainted: o.tainted, triggeredBy: o.triggeredBy ?? null, actor: o.actor });
}

const trig = (w: WorkflowRow) => (w.trigger ?? {}) as Record<string, unknown> & { kind?: string };

export async function fireSchedule(ctx: Ctx, workflowId: string, firedAtMs: number) {
  const [w] = await ctx.db.select().from(workflows).where(eq(workflows.id, workflowId));
  if (!w || trig(w).kind !== "schedule") return null;
  const minute = Math.floor(firedAtMs / 60_000);
  const r = await fire(ctx, w, { firedAt: new Date(minute * 60_000).toISOString() }, `schedule:${minute}`, { actor: "system:schedule" });
  return r?.run.id ?? null;
}

/** Webhook: the secret in the URL must match; with `x-tavix-signature: v1=hex(HMAC(secret, ts + "." + body))` it must verify too (required when the trigger sets `signed: true`). */
export async function onWebhook(ctx: Ctx, o: { workflowId: string; secret: string; rawBody: string; headers: Record<string, string | string[] | undefined> }): Promise<StartResult | null> {
  const [w] = await ctx.db.select().from(workflows).where(eq(workflows.id, o.workflowId));
  if (!w || trig(w).kind !== "webhook" || !hookSecretMatches(ctx, w, o.secret)) throw notFound("Not found");
  const sig = String(o.headers["x-tavix-signature"] ?? "");
  const ts = String(o.headers["x-tavix-timestamp"] ?? "");
  if (sig || trig(w).signed === true) {
    const age = Math.abs(ctx.clock.now() / 1000 - Number(ts));
    const want = `v1=${createHmac("sha256", o.secret).update(`${ts}.${o.rawBody}`).digest("hex")}`;
    if (!ts || !Number.isFinite(age) || age > 300 || !safeEqual(sig, want)) throw new HttpError(401, "unauthorized", "Bad signature");
  }
  let payload: Record<string, unknown>;
  try { const p = o.rawBody.trim() ? JSON.parse(o.rawBody) : {}; payload = p && typeof p === "object" && !Array.isArray(p) ? p : { body: p }; }
  catch { payload = { body: o.rawBody.slice(0, 100_000) }; }
  const delivery = String(o.headers["idempotency-key"] ?? o.headers["x-tavix-delivery"] ?? "") || sha(`${ts}:${o.rawBody}`);
  if (w.status !== "active") throw new HttpError(409, "conflict", "This workflow isn't active");
  if (await throttled(ctx, w)) throw new HttpError(429, "rate_limited", "Too many runs for this workflow; slow down");
  // Webhook payloads come from outside the org: the run is tainted (outbound actions need approval).
  return startRun(ctx, w, { payload: { ...payload, _webhook: { delivery } }, mode: "live", triggerKey: `webhook:${delivery.slice(0, 200)}`, tainted: true, actor: "webhook" });
}

export interface InboundEmail {
  from: string; subject?: string; text?: string; html?: string; messageId?: string; date?: string;
  attachments?: Array<{ filename: string; contentType?: string; content: Uint8Array | string /* base64 */ }>;
}

/** Called by the mailbox integration (E3.2) for mail to a teammate's address (`<name>.<org>@<AGENT_EMAIL_DOMAIN>`). */
export async function onInboundEmail(ctx: Ctx, to: string, msg: InboundEmail): Promise<string[]> {
  const addr = to.trim().toLowerCase();
  const [a] = await ctx.db.select().from(agents).where(eq(sql`lower(${agents.mailbox})`, addr));
  const local = addr.split("@")[0]!.split(".")[0]!;
  const ws = (await ctx.db.select().from(workflows).where(and(eq(workflows.status, "active"), sql`${workflows.trigger}->>'kind' = 'email'`)))
    .filter((w) => (a && w.agentId === a.userId && !trig(w).mailbox) || (trig(w).mailbox && String(trig(w).mailbox).toLowerCase() === local && (!a || w.orgId === a.orgId)));
  if (!ws.length) return [];
  const runs: string[] = [];
  const key = `email:${(msg.messageId ?? sha(`${msg.from}|${msg.subject ?? ""}|${msg.date ?? ""}|${msg.text ?? ""}`)).slice(0, 200)}`;
  for (const w of ws) {
    const domains = (await ctx.db.select({ d: orgDomains.domain }).from(orgDomains).where(eq(orgDomains.orgId, w.orgId))).map((d) => d.d.toLowerCase());
    const senderDomain = msg.from.toLowerCase().split("@").pop()?.replace(/>.*$/, "") ?? "";
    const external = !domains.some((d) => senderDomain === d || senderDomain.endsWith(`.${d}`));
    const attachments = [];
    for (const [i, f] of (msg.attachments ?? []).entries()) {
      const bytes = typeof f.content === "string" ? new Uint8Array(Buffer.from(f.content, "base64")) : f.content;
      const fileId = `${w.orgId}/workflows/inbound/${sha(key)}/${i}-${f.filename.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
      await wdeps(ctx).blobs.putBlob(fileId, bytes, f.contentType ?? "application/octet-stream");
      attachments.push({ fileId, filename: f.filename, mime: f.contentType ?? null, size: bytes.length });
    }
    const r = await fire(ctx, w, { from: msg.from, to, subject: msg.subject ?? "", text: (msg.text ?? "").slice(0, 100_000), messageId: msg.messageId ?? null, attachments, external },
      key, { tainted: external, actor: "email" });
    if (r) runs.push(r.run.id);
  }
  return runs;
}

export interface SlackEvent {
  orgId: string; type: "mention" | "message" | "reaction" | "command"; channel: string; channelType?: string; user?: string | null;
  text?: string; ts?: string; threadTs?: string | null; eventId: string; external?: boolean;
}

/** Called by the Slack app (E3.1) for each event in an org's workspace. */
export async function onSlackEvent(ctx: Ctx, ev: SlackEvent): Promise<string[]> {
  const ws = (await ctx.db.select().from(workflows).where(and(eq(workflows.orgId, ev.orgId), eq(workflows.status, "active"), sql`${workflows.trigger}->>'kind' = 'slack'`)))
    .filter((w) => trig(w).event === ev.type && (!trig(w).channel || trig(w).channel === ev.channel));
  const runs: string[] = [];
  for (const w of ws) {
    const r = await fire(ctx, w, { ...ev }, `slack:${ev.eventId.slice(0, 200)}`, { tainted: !!ev.external, actor: "slack" });
    if (r) runs.push(r.run.id);
  }
  return runs;
}

export interface AppEvent { source: string; event: string; data?: Record<string, unknown>; id?: string; depth?: number; triggeredBy?: string | null }

/** App events (`member.joined`, `ticket.created`, …). Events emitted by a workflow carry depth+1; past 3 they're dropped. */
export async function emit(ctx: Ctx, orgId: string, e: AppEvent): Promise<string[]> {
  const depth = e.depth ?? 0;
  if (depth > MAX_EVENT_DEPTH) {
    await writeAudit(ctx.db, { orgId, actor: "system:workflows", action: "workflow.trigger.loop_guard", target: `${e.source}:${e.event}`, meta: { depth } });
    return [];
  }
  const ws = (await ctx.db.select().from(workflows).where(and(eq(workflows.orgId, orgId), inArray(workflows.status, ["active"]), sql`${workflows.trigger}->>'kind' = 'event'`)))
    .filter((w) => String(trig(w).source ?? "").split("|").includes(e.source) && trig(w).event === e.event);
  const runs: string[] = [];
  const key = `event:${(e.id ?? sha(JSON.stringify([e.source, e.event, e.data ?? {}, ctx.clock.now()]))).slice(0, 200)}`;
  for (const w of ws) {
    const r = await fire(ctx, w, { source: e.source, event: e.event, ...(e.data ?? {}), depth }, key, { triggeredBy: e.triggeredBy ?? null, actor: `event:${e.source}` });
    if (r) runs.push(r.run.id);
  }
  return runs;
}

/** Mail already received by the mailbox integration (E3.2): attachments are in the blob store; taint decided there. */
export async function onMailboxEmail(ctx: Ctx, e: { orgId: string; agentId: string; mailbox: string; from: string; to: string[]; subject: string; text: string;
  messageId: string | null; tainted: boolean; attachments: Array<{ name: string; mime: string; size: number; blobKey: string }> }): Promise<string[]> {
  const local = e.mailbox.toLowerCase().split("@")[0]!.split(".")[0]!;
  const ws = (await ctx.db.select().from(workflows).where(and(eq(workflows.orgId, e.orgId), eq(workflows.status, "active"), sql`${workflows.trigger}->>'kind' = 'email'`)))
    .filter((w) => (w.agentId === e.agentId && !trig(w).mailbox) || (trig(w).mailbox && String(trig(w).mailbox).toLowerCase() === local));
  const key = `email:${(e.messageId ?? sha(`${e.from}|${e.subject}|${e.text}`)).slice(0, 200)}`;
  const runs: string[] = [];
  for (const w of ws) {
    const r = await fire(ctx, w, { from: e.from, to: e.to.join(", "), subject: e.subject, text: e.text.slice(0, 100_000), messageId: e.messageId, external: e.tainted,
      attachments: e.attachments.map((a) => ({ fileId: a.blobKey, filename: a.name, mime: a.mime, size: a.size })) }, key, { tainted: e.tainted, actor: "email" });
    if (r) runs.push(r.run.id);
  }
  return runs;
}
