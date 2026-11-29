// Card actions shared by Teams (Action.Execute) and Google Chat (card clicks): approvals, access requests, proposals,
// answer feedback and "save as verified". The clicking user is mapped to an org person and checked exactly like a
// signed-in caller on the web (approver or policy.manage, document owner, teammate owner). Money approvals are never
// approved in chat: the reply deep-links to the app. Every click is audited as `<platform>.action` {verb, outcome}.
import type { ApprovalDto, Role } from "@hermes/protocol";
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import type { Ctx } from "../../context";
import { accessRequests, approvals, documents, memberships, users } from "../../db/schema";
import { HttpError } from "../../lib/errors";
import { decideProposal, getAgent } from "../../services/agents";
import { approvalDto, decideApproval } from "../../services/approvals";
import { writeAudit } from "../../services/audit";
import { createAccessRequest, decideAccessRequest } from "../../services/knowledge/access";
import { requirePrincipal, spacesFor } from "../../services/knowledge/acl";
import { saveAnswer, upsertGap, verifyAnswer } from "../../services/knowledge/curation";
import { queryHash } from "../../services/knowledge/search";
import { workUrl } from "../../services/notify";
import { loadChatAnswer, PAUSED_TEXT, unmappedText } from "./ask";
import type { ChatPlatform } from "./store";
import { redisKey } from "../../lib/redis";

export const VERBS = ["approval_approve", "approval_deny", "access_request", "access_approve", "access_deny", "proposal_accept", "proposal_reject",
  "feedback_up", "feedback_down", "answer_verify"] as const;
export type Verb = (typeof VERBS)[number];

export interface AccessNotice { ownerId: string; id: string; requester: string; title: string; reason: string }
export type ActionOutcome =
  | { kind: "text"; text: string }
  | { kind: "approval"; text: string; approval: ApprovalDto; who: string; url: string }
  | { kind: "access_requested"; text: string; notice: AccessNotice | null }
  | { kind: "decided"; text: string };

export const requesterLabel = (u: { name: string; kind: string } | undefined) => (u ? (u.kind === "agent" ? `${u.name} (AI teammate)` : u.name) : "Someone");

export async function chatAction(ctx: Ctx, o: { platform: ChatPlatform; orgId: string; orgName: string; killed: boolean; userId: string | null; verb: string; value: string; actor: string }): Promise<ActionOutcome> {
  const text = (t: string): ActionOutcome => ({ kind: "text", text: t });
  const audit = (outcome: string, meta: Record<string, unknown> = {}, userId: string | null = o.userId) => writeAudit(ctx.db, {
    userId, orgId: o.orgId, actor: o.actor, action: `${o.platform}.action`, target: o.value.slice(0, 200) || null, meta: { verb: o.verb, outcome, ...meta },
  });
  if (!(VERBS as readonly string[]).includes(o.verb)) return text("That button doesn't do anything anymore.");
  if (o.killed) return text(PAUSED_TEXT);
  if (!o.userId) { await audit("unmapped", {}, null); return text(unmappedText(o.platform, o.orgName)); }
  const userId = o.userId;
  const [m] = await ctx.db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, o.orgId), eq(memberships.userId, userId), eq(memberships.status, "active")));
  if (!m) { await audit("not_member"); return text(unmappedText(o.platform, o.orgName)); }
  const caller = { userId, deviceId: `${o.platform}:${o.orgId}`, orgId: o.orgId, role: m.role as Role };
  const fail = async (err: unknown, what: string): Promise<ActionOutcome> => {
    if (!(err instanceof HttpError)) throw err;
    await audit("refused", { status: err.status, code: err.code, what });
    return text(err.message);
  };

  switch (o.verb as Verb) {
    case "approval_approve":
    case "approval_deny": {
      const approve = o.verb === "approval_approve";
      const [row] = /^[0-9a-f-]{36}$/i.test(o.value) ? await ctx.db.select().from(approvals).where(and(eq(approvals.id, o.value), eq(approvals.orgId, o.orgId))) : [];
      if (!row) { await audit("not_found"); return text("That approval no longer exists."); }
      const url = workUrl(ctx, `approvals?id=${row.id}`);
      if (approve && row.requiresPasskey) {
        await audit("money_refused", { approvalId: row.id });
        return text(`Money approvals need your passkey, so they can't be approved here. Approve in the app: ${url}`);
      }
      try {
        const d = await decideApproval(ctx, caller, row.id, { approve, note: `Decided in ${o.platform === "teams" ? "Microsoft Teams" : "Google Chat"}` });
        await audit(approve ? "approved" : "denied", { approvalId: row.id });
        const [req] = await ctx.db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, d.requesterId));
        const [me] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, userId));
        return { kind: "approval", text: `${approve ? "Approved" : "Denied"} by ${me?.name ?? "you"}.`, approval: d, who: requesterLabel(req), url };
      } catch (err) { return fail(err, "approval"); }
    }
    case "access_request": {
      try {
        const pr = await requirePrincipal(ctx.db, userId, o.orgId);
        const r = await createAccessRequest(ctx, pr, o.value, `Requested from ${o.platform === "teams" ? "Microsoft Teams" : "Google Chat"}`, o.actor);
        await audit("access_requested", { requestId: r.id });
        let notice: AccessNotice | null = null;
        if (r.ownerId) {
          const [d] = await ctx.db.select({ title: documents.title }).from(documents).where(eq(documents.id, r.documentId));
          notice = { ownerId: r.ownerId, id: r.id, requester: pr.name, title: d?.title ?? "a document", reason: r.reason };
        }
        return { kind: "access_requested", text: "I've asked the owner for access. You'll hear back when they decide.", notice };
      } catch (err) { return fail(err, "access_request"); }
    }
    case "access_approve":
    case "access_deny": {
      const approve = o.verb === "access_approve";
      try {
        const pr = await requirePrincipal(ctx.db, userId, o.orgId);
        const r = await decideAccessRequest(ctx, pr, o.value, approve, o.actor);
        await audit(approve ? "access_shared" : "access_declined", { requestId: r.id });
        const [rq] = await ctx.db.select({ name: users.name }).from(users).innerJoin(accessRequests, eq(accessRequests.requesterId, users.id)).where(eq(accessRequests.id, r.id));
        const extra = approve && r.needsSpaceAccess ? " They still need to be added to the Space to see it in answers." : "";
        return { kind: "decided", text: `${approve ? "Shared with" : "Declined for"} ${rq?.name ?? "them"}.${extra}` };
      } catch (err) { return fail(err, "access_decision"); }
    }
    case "proposal_accept":
    case "proposal_reject": {
      const [agentId, taskId] = o.value.split(":");
      try {
        const agent = await getAgent(ctx, o.orgId, agentId ?? "");
        await decideProposal(ctx, caller, agent, taskId ?? "", o.verb === "proposal_accept");
        await audit(o.verb === "proposal_accept" ? "proposal_accepted" : "proposal_rejected", { agentId, taskId });
        return { kind: "decided", text: o.verb === "proposal_accept" ? "Accepted." : "Rejected." };
      } catch (err) { return fail(err, "proposal"); }
    }
    case "feedback_up":
    case "feedback_down": {
      const s = await loadChatAnswer(ctx, o.value);
      if (!s || s.orgId !== o.orgId) return text("That answer is too old to rate.");
      const first = await ctx.redis.set(redisKey("chat", "fb", o.value, userId), "1", "EX", 7 * 86400, "NX");
      if (!first) return text("You already rated this answer.");
      const helpful = o.verb === "feedback_up";
      let gapId: string | null = null;
      if (!helpful) {
        try { gapId = await upsertGap(ctx, await requirePrincipal(ctx.db, userId, o.orgId), s.question, null); } catch (err) { return fail(err, "feedback"); }
      }
      await writeAudit(ctx.db, { userId, orgId: o.orgId, actor: o.actor, action: "knowledge.answer.feedback", target: s.verifiedAnswerId,
        meta: { helpful, queryHash: queryHash(s.question), channel: s.channel, documentIds: s.citations.map((c) => c.documentId), gapId } });
      return text(helpful ? "Thanks, glad it helped." : "Thanks. I've flagged this as a gap so a Space owner can fill it in.");
    }
    case "answer_verify": {
      const s = await loadChatAnswer(ctx, o.value);
      if (!s || s.orgId !== o.orgId) return text("That answer is too old to save.");
      try {
        const pr = await requirePrincipal(ctx.db, userId, o.orgId);
        const editable = (await spacesFor(ctx.db, pr)).filter((x) => x.role !== "reader" && x.kind !== "personal").map((x) => x.id);
        const ids = [...new Set(s.citations.map((c) => c.documentId))];
        const docs = ids.length ? await ctx.db.select({ id: documents.id, spaceId: documents.spaceId }).from(documents).where(and(eq(documents.orgId, o.orgId), inArray(documents.id, ids))) : [];
        const cited = new Map(docs.map((d) => [d.id, d.spaceId]));
        const spaceId = s.citations.map((c) => cited.get(c.documentId)).find((sp) => sp && editable.includes(sp));
        if (!spaceId) { await audit("refused", { what: "verify", reason: "not_editor" }); return text("Only owners and editors of the Space these sources come from can save verified answers."); }
        const saved = await saveAnswer(ctx, pr, { question: s.question, answer_md: s.answer_md, spaceId, citations: s.citations });
        await verifyAnswer(ctx, pr, saved.id, {});
        await audit("answer_verified", { answerId: saved.id, spaceId });
        return text("Saved as a verified answer. I'll use it the next time someone asks this.");
      } catch (err) { return fail(err, "verify"); }
    }
  }
}

/** Pending approval rows for a person (the "approvals" command). */
export async function pendingApprovalsFor(ctx: Ctx, orgId: string, userId: string) {
  const rows = await ctx.db.select().from(approvals).where(and(eq(approvals.orgId, orgId), eq(approvals.approverId, userId), eq(approvals.status, "pending"), gt(approvals.expiresAt, new Date(ctx.clock.now()))))
    .orderBy(desc(approvals.createdAt)).limit(10);
  const names = new Map(rows.length ? (await ctx.db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, rows.map((r) => r.requesterId)))).map((u) => [u.id, requesterLabel(u)]) : []);
  return rows.map((r) => ({ dto: approvalDto(r), who: names.get(r.requesterId) ?? "Someone", url: workUrl(ctx, `approvals?id=${r.id}`) }));
}
