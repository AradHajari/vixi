// Teammate mailbox routes and wiring (E3.2).
//   POST /v1/integrations/email/inbound[?provider=resend|postmark|generic]   provider webhook (signed), raw body
//   POST /internal/agents/mail/send   a teammate sends as itself (gated by the plugin's policy hook like every tool)
// When an email task finishes, the teammate replies in the same thread, but only to a trusted (internal, SPF/DKIM
// passing) sender; replying to outside senders goes through the teammate's own send tool and its policy check.
import { EvaluateBody, RunRef } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../../context";
import { agents, approvals, orgs } from "../../db/schema";
import type { AuthHooks } from "../../lib/auth";
import { forbidden, HttpError, notConfigured } from "../../lib/errors";
import { parse } from "../../lib/validate";
import { onTaskFinished, useExecutionGrant, type TaskRow } from "../../services/agents";
import { writeAudit } from "../../services/audit";
import { evaluateFor, orgKilled } from "../../services/policy";
import { adaptGeneric, adaptPostmark, adaptResend, detectProvider, fetchResendBody, processInbound, verifyInbound } from "./inbound";
import { sendAsTeammate } from "./mailbox";
import { redisKey } from "../../lib/redis";

export { setMailSender, mailSender, MemoryMailSender, ResendMailSender, LogMailSender, sendAsTeammate, type MailSender, type OutboundMail } from "./mailbox";

const INBOUND_BODY_LIMIT = 35 * 1024 * 1024;

export function mailRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  app.register(async (s) => {
    s.removeAllContentTypeParsers();
    s.addContentTypeParser("*", { parseAs: "string", bodyLimit: INBOUND_BODY_LIMIT }, (_req, body, done) => done(null, String(body ?? "")));
    s.post<{ Querystring: { provider?: string } }>("/v1/integrations/email/inbound", { bodyLimit: INBOUND_BODY_LIMIT }, async (req, reply) => {
      const secret = ctx.env.WORK_MAIL_INBOUND_SECRET;
      if (!secret) { ctx.log.warn("inbound teammate email is not configured (WORK_MAIL_INBOUND_SECRET)"); throw notConfigured("Inbound teammate email isn't available on this server yet."); }
      const body = typeof req.body === "string" ? req.body : "";
      const provider = detectProvider(req.headers, req.query.provider);
      if (!provider || !verifyInbound(provider, secret, req.headers, body, ctx.clock.now())) {
        return reply.status(401).send({ error: { code: "bad_signature", message: "Invalid webhook signature" } });
      }
      let p: Record<string, unknown>;
      try { p = JSON.parse(body); } catch { throw new HttpError(400, "invalid", "Malformed JSON"); }
      if (provider === "resend" && p.type && p.type !== "email.received") return { status: "ignored", reason: "event_type" };
      let n = provider === "postmark" ? adaptPostmark(p) : provider === "resend" ? adaptResend(p) : adaptGeneric(p);
      if (provider === "resend" && (n as { needsFetch?: boolean }).needsFetch) n = await fetchResendBody(ctx, n);
      return processInbound(ctx, n);
    });
  });

  const SendBody = z.object({
    to: z.array(z.string().email().max(320)).min(1).max(20), cc: z.array(z.string().email().max(320)).max(20).default([]),
    subject: z.string().trim().min(1).max(300), text: z.string().min(1).max(100_000),
    html: z.string().max(500_000).optional(), inReplyTo: z.string().max(500).optional(), references: z.array(z.string().max(500)).max(20).optional(),
    // Policy context from the plugin (the send_email tool), re-checked here so a call that skipped the hook can't send.
    runRef: RunRef.default({}), tainted: z.boolean().default(false), taintReasons: z.array(z.string().max(300)).max(20).default([]),
    classification: z.enum(["public", "internal", "confidential", "restricted"]).nullable().optional(),
    approvalId: z.string().uuid().optional(), execution: z.object({ proposalId: z.string().uuid(), token: z.string().min(16).max(200) }).optional(),
  });
  app.post("/internal/agents/mail/send", { preHandler: hooks.requireInstance, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req) => {
    const b = parse(SendBody, req.body);
    const [a] = await ctx.db.select().from(agents).where(eq(agents.userId, req.instance!.userId));
    if (!a) throw forbidden("Only AI teammates have a mailbox");
    if (["paused", "retired", "draft"].includes(a.stage)) throw forbidden("This teammate can't send email right now");
    const [o] = await ctx.db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, a.orgId));
    if (orgKilled(o?.settings)) throw forbidden("Vixi AI is paused for this organization");
    await sendGate(ctx, a, b, `instance:${req.instance!.id}`);
    const r = await sendAsTeammate(ctx, a, { ...b, actor: `instance:${req.instance!.id}` });
    return { id: r.id, messageId: r.messageId, from: a.mailbox };
  });
}

type SendInput = {
  to: string[]; cc: string[]; subject: string; text: string; runRef: Record<string, unknown>; tainted: boolean; taintReasons: string[];
  classification?: "public" | "internal" | "confidential" | "restricted" | null; approvalId?: string; execution?: { proposalId: string; token: string };
};

/**
 * Server-side policy for a teammate's email (defense in depth behind the plugin's hook): the same evaluate as the
 * hook, over the full body (DLP sees all of it) and with the run's inherited taint. allow → send. approve → only with
 * the approved approval the hook waited for (`approvalId`, requester = this teammate, tool send_email, once). propose
 * (shadow) or an approval the owner's acceptance stands for → only with the consumed execution token of an accepted
 * proposal (once, 15 min). deny → never. Refusals are audited as `agent.mail.refused`.
 */
export async function sendGate(ctx: Ctx, a: typeof agents.$inferSelect, b: SendInput, actor: string) {
  const args = { to: b.to, ...(b.cc.length ? { cc: b.cc } : {}), subject: b.subject, body: b.text };
  const body = EvaluateBody.parse({ tool: "send_email", args, context: { tainted: b.tainted, taintReasons: b.taintReasons, runRef: b.runRef, classification: b.classification ?? null, recipients: [...b.to, ...b.cc] } });
  let d = await evaluateFor(ctx, a.userId, body);
  const refuse = async (code: "policy_denied" | "approval_required" | "proposed", message: string) => {
    await writeAudit(ctx.db, { userId: a.userId, orgId: a.orgId, actor, action: "agent.mail.refused", target: a.userId, meta: { code, decision: d.decision, reason: d.reason, risk: d.risk, recipients: b.to.length + b.cc.length, dlp: d.dlp?.findings.map((f) => ({ kind: f.kind, count: f.count })) ?? [] } });
    throw new HttpError(403, code, message);
  };
  if (d.decision === "deny") return refuse("policy_denied", `Blocked by your organization's policy: ${d.reason}`);
  if (d.decision === "allow") return;
  if (b.execution && await useExecutionGrant(ctx, a.userId, b.runRef as { sessionId?: string }, "send_email", b.execution)) {
    d = await evaluateFor(ctx, a.userId, body, { proposalAccepted: true });
    if (d.decision === "allow") return;
    if (d.decision === "deny") return refuse("policy_denied", `Blocked by your organization's policy: ${d.reason}`);
  }
  if (d.decision === "approve" && b.approvalId) {
    const [ap] = await ctx.db.select().from(approvals).where(and(eq(approvals.id, b.approvalId), eq(approvals.requesterId, a.userId), eq(approvals.tool, "send_email"), eq(approvals.status, "approved")));
    const fresh = ap?.decidedAt && ctx.clock.now() - ap.decidedAt.getTime() < 24 * 3600_000;
    // The approval covers the email the person saw: same recipients, subject and body (not just "some send_email").
    const sameEmail = !!ap && mailKey(ap.argsPreview) === mailKey(args);
    if (ap && fresh && sameEmail && (await ctx.redis.set(redisKey("approval", "used", ap.id), "1", "EX", 7 * 86400, "NX")) === "OK") return;
  }
  if (d.decision === "propose") return refuse("proposed", "This teammate is in shadow mode: emails are proposed, not sent.");
  return refuse("approval_required", `This email needs an approved request first: ${d.reason}`);
}

/** The parts of a send_email call an approval is bound to (recipients as sets, subject and body as sent). */
function mailKey(a: Record<string, unknown>): string {
  const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).filter((x): x is string => typeof x === "string").map((x) => x.trim().toLowerCase()).filter(Boolean).sort();
  return JSON.stringify([list(a.to), list(a.cc), String(a.subject ?? "").slice(0, 300), String(a.body ?? a.text ?? "").slice(0, 100_000)]);
}

/** Task listener: reply in the email thread to a trusted sender. */
export async function replyByEmail(ctx: Ctx, t: TaskRow) {
  if (t.source !== "email" || t.proposal || t.status !== "done") return;
  const input = t.input as { tainted?: boolean; email?: { from?: string; subject?: string; messageId?: string | null; references?: string[] } };
  if (input.tainted || !input.email?.from) return;
  const summary = (t.result as { summary?: string } | null)?.summary;
  if (!summary) return;
  const [a] = await ctx.db.select().from(agents).where(eq(agents.userId, t.agentId));
  if (!a?.mailbox || ["paused", "retired", "draft"].includes(a.stage)) return;
  const [o] = await ctx.db.select({ settings: orgs.settings }).from(orgs).where(eq(orgs.id, a.orgId));
  if (orgKilled(o?.settings)) return; // the kill switch also stops automatic replies
  const mail = {
    to: [input.email.from], subject: input.email.subject || t.title, text: summary, inReplyTo: input.email.messageId ?? null,
    references: input.email.references ?? [], actor: `agent:${a.userId}`,
  };
  // The reply answers the verified internal sender who asked, so "needs approval" doesn't apply; what the org's policy
  // and DLP forbid outright (deny / blocked secrets) does, and that refusal is audited like any other.
  const d = await evaluateFor(ctx, a.userId, EvaluateBody.parse({
    tool: "send_email", args: { to: mail.to, subject: mail.subject, body: mail.text },
    context: { tainted: false, taintReasons: [], runRef: { sessionId: t.sessionId ?? null, taskId: t.id }, classification: null, recipients: mail.to },
  }));
  if (d.decision === "deny") {
    await writeAudit(ctx.db, { userId: a.userId, orgId: a.orgId, actor: mail.actor, action: "agent.mail.refused", target: a.userId, meta: { code: "policy_denied", decision: d.decision, reason: d.reason, auto_reply: true } });
    return;
  }
  await sendAsTeammate(ctx, a, mail);
}

let refs = 0;
let unregister: (() => void) | null = null;
export function initMail(): () => void {
  if (refs++ === 0) unregister = onTaskFinished((c, t) => replyByEmail(c, t));
  return () => { if (--refs === 0) { unregister?.(); unregister = null; } };
}
