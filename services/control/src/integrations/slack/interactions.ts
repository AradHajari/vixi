// Interactivity (block_actions): approvals, access requests, shadow proposals, answer feedback and "save as verified".
// The clicking Slack user is mapped to an org person and checked exactly like the web routes check a signed-in caller
// (approver or policy.manage fallback, document owner, teammate owner). Money approvals are never approved here.
// Every decision is audited (the service's own audit entry plus `slack.action` with the outcome).
import type { Role } from "@hermes/protocol";
import { and, eq, inArray } from "drizzle-orm";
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
import { respond } from "./api";
import { loadAnswer } from "./ask";
import { approvalBlocks, esc, UNMAPPED_TEXT } from "./blocks";
import { publishHome } from "./home";
import { dmAccessRequest } from "./notify";
import { type Install, mapSlackUser, sdeps } from "./store";
import { redisKey } from "../../lib/redis";

interface Action { action_id: string; value?: string; block_id?: string }
export interface BlockActions {
  type: string; team?: { id: string }; user?: { id: string }; actions?: Action[]; response_url?: string;
  container?: { type?: string; channel_id?: string; message_ts?: string; is_ephemeral?: boolean }; view?: { type?: string };
}

export async function handleInteraction(ctx: Ctx, inst: Install, p: BlockActions) {
  if (p.type !== "block_actions" || !p.user?.id) return;
  for (const a of p.actions ?? []) await handleAction(ctx, inst, p, a);
}

async function handleAction(ctx: Ctx, inst: Install, p: BlockActions, a: Action) {
  const slackUser = p.user!.id;
  const reply = async (text: string, o: { replace?: boolean; blocks?: unknown[] } = {}) => {
    if (p.response_url) {
      await respond(sdeps(ctx).fetch, p.response_url, o.replace
        ? { replace_original: true, text, ...(o.blocks ? { blocks: o.blocks } : {}) }
        : { response_type: "ephemeral", replace_original: false, text });
    }
  };
  const audit = (outcome: string, meta: Record<string, unknown> = {}, userId: string | null = null) => writeAudit(ctx.db, {
    userId, orgId: inst.orgId, actor: `slack:${inst.teamId}:${slackUser}`, action: "slack.action", target: a.value?.slice(0, 200) ?? null,
    meta: { actionId: a.action_id, outcome, ...meta },
  });
  if (a.action_id === "open_app" || a.action_id.startsWith("open_teammate_")) return;
  if (inst.killed) return reply("Vixi AI is paused for your organization right now.");
  const who = await mapSlackUser(ctx, inst, slackUser);
  if (!who.userId) { await audit("unmapped"); return reply(UNMAPPED_TEXT(inst.orgName)); }
  const userId = who.userId;
  const [m] = await ctx.db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, inst.orgId), eq(memberships.userId, userId), eq(memberships.status, "active")));
  if (!m) { await audit("not_member", {}, userId); return reply(UNMAPPED_TEXT(inst.orgName)); }
  const caller = { userId, deviceId: `slack:${inst.teamId}`, orgId: inst.orgId, role: m.role as Role };
  const actor = `slack:${inst.teamId}:${slackUser}`;
  const fail = async (err: unknown, what: string) => {
    if (!(err instanceof HttpError)) throw err;
    await audit("refused", { status: err.status, code: err.code, what }, userId);
    return reply(err.message);
  };

  switch (a.action_id) {
    case "approval_approve":
    case "approval_deny": {
      const approve = a.action_id === "approval_approve";
      const id = a.value ?? "";
      const [row] = /^[0-9a-f-]{36}$/i.test(id) ? await ctx.db.select().from(approvals).where(and(eq(approvals.id, id), eq(approvals.orgId, inst.orgId))) : [];
      if (!row) { await audit("not_found", {}, userId); return reply("That approval no longer exists."); }
      const url = workUrl(ctx, `approvals?id=${row.id}`);
      if (approve && row.requiresPasskey) {
        await audit("money_refused", { approvalId: row.id }, userId);
        return reply(`Money approvals need your passkey, so they can't be approved in Slack. Approve in the app: ${url}`);
      }
      try {
        const d = await decideApproval(ctx, caller, row.id, { approve, note: "Decided in Slack" });
        await audit(approve ? "approved" : "denied", { approvalId: row.id }, userId);
        const [req] = await ctx.db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, d.requesterId));
        const whoName = req ? (req.kind === "agent" ? `${req.name} (AI teammate)` : req.name) : "Someone";
        return reply(`${approve ? "Approved" : "Denied"} by <@${slackUser}>.`, { replace: !p.container?.is_ephemeral && p.view?.type !== "home", blocks: approvalBlocks(d, whoName, url) });
      } catch (err) { return fail(err, "approval"); }
      finally { if (p.view?.type === "home") await publishHome(ctx, inst, slackUser).catch(() => undefined); }
    }
    case "access_request": {
      try {
        const pr = await requirePrincipal(ctx.db, userId, inst.orgId);
        const r = await createAccessRequest(ctx, pr, a.value ?? "", "Requested from Slack", actor);
        await audit("access_requested", { requestId: r.id }, userId);
        if (r.ownerId) {
          const [d] = await ctx.db.select({ title: documents.title }).from(documents).where(eq(documents.id, r.documentId));
          await dmAccessRequest(ctx, inst, { ownerId: r.ownerId, id: r.id, requester: pr.name, title: d?.title ?? "a document", reason: r.reason }).catch(() => undefined);
        }
        return reply("I've asked the owner for access. You'll hear back when they decide.");
      } catch (err) { return fail(err, "access_request"); }
    }
    case "access_approve":
    case "access_deny": {
      const approve = a.action_id === "access_approve";
      try {
        const pr = await requirePrincipal(ctx.db, userId, inst.orgId);
        const r = await decideAccessRequest(ctx, pr, a.value ?? "", approve, actor);
        await audit(approve ? "access_shared" : "access_declined", { requestId: r.id }, userId);
        const [rq] = await ctx.db.select({ name: users.name }).from(users).innerJoin(accessRequests, eq(accessRequests.requesterId, users.id)).where(eq(accessRequests.id, r.id));
        const extra = approve && r.needsSpaceAccess ? " They still need to be added to the Space to see it in answers." : "";
        return reply(`${approve ? "Shared with" : "Declined for"} ${esc(rq?.name ?? "them")}.${extra}`, { replace: true });
      } catch (err) { return fail(err, "access_decision"); }
    }
    case "proposal_accept":
    case "proposal_reject": {
      const [agentId, taskId] = (a.value ?? "").split(":");
      try {
        const agent = await getAgent(ctx, inst.orgId, agentId ?? "");
        await decideProposal(ctx, caller, agent, taskId ?? "", a.action_id === "proposal_accept");
        await audit(a.action_id === "proposal_accept" ? "proposal_accepted" : "proposal_rejected", { agentId, taskId }, userId);
        if (p.view?.type === "home") await publishHome(ctx, inst, slackUser);
        else await reply(a.action_id === "proposal_accept" ? "Accepted." : "Rejected.");
        return;
      } catch (err) { return fail(err, "proposal"); }
    }
    case "feedback_up":
    case "feedback_down": {
      const s = await loadAnswer(ctx, a.value ?? "");
      if (!s || s.orgId !== inst.orgId) return reply("That answer is too old to rate.");
      const first = await ctx.redis.set(redisKey("slack", "fb", a.value ?? "", userId), "1", "EX", 7 * 86400, "NX");
      if (!first) return reply("You already rated this answer.");
      const helpful = a.action_id === "feedback_up";
      let gapId: string | null = null;
      if (!helpful) {
        try { gapId = await upsertGap(ctx, await requirePrincipal(ctx.db, userId, inst.orgId), s.question, null); } catch (err) { return fail(err, "feedback"); }
      }
      await writeAudit(ctx.db, { userId, orgId: inst.orgId, actor, action: "knowledge.answer.feedback", target: s.verifiedAnswerId,
        meta: { helpful, queryHash: queryHash(s.question), channel: s.channel, documentIds: s.citations.map((c) => c.documentId), gapId } });
      return reply(helpful ? "Thanks, glad it helped." : "Thanks. I've flagged this as a gap so a Space owner can fill it in.");
    }
    case "answer_verify": {
      const s = await loadAnswer(ctx, a.value ?? "");
      if (!s || s.orgId !== inst.orgId) return reply("That answer is too old to save.");
      try {
        const pr = await requirePrincipal(ctx.db, userId, inst.orgId);
        const editable = (await spacesFor(ctx.db, pr)).filter((x) => x.role !== "reader" && x.kind !== "personal").map((x) => x.id);
        const ids = [...new Set(s.citations.map((c) => c.documentId))];
        const docs = ids.length ? await ctx.db.select({ id: documents.id, spaceId: documents.spaceId }).from(documents).where(and(eq(documents.orgId, inst.orgId), inArray(documents.id, ids))) : [];
        const cited = new Map(docs.map((d) => [d.id, d.spaceId]));
        const spaceId = s.citations.map((c) => cited.get(c.documentId)).find((sp) => sp && editable.includes(sp));
        if (!spaceId) { await audit("refused", { what: "verify", reason: "not_editor" }, userId); return reply("Only owners and editors of the Space these sources come from can save verified answers."); }
        const saved = await saveAnswer(ctx, pr, { question: s.question, answer_md: s.answer_md, spaceId, citations: s.citations });
        await verifyAnswer(ctx, pr, saved.id, {});
        await audit("answer_verified", { answerId: saved.id, spaceId }, userId);
        return reply("Saved as a verified answer. I'll use it the next time someone asks this.");
      } catch (err) { return fail(err, "verify"); }
    }
    default:
      return;
  }
}
