// Outbound Slack delivery registered into the platform hooks: approval DMs (with buttons) for approvers who are mapped
// Slack users, teammate digests to a channel (or the owner's DM), access-request DMs to document owners, and the
// `SlackSender` the workflows engine's notify step uses.
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, approvals, users } from "../../db/schema";
import { approvalDto } from "../../services/approvals";
import type { SlackHook } from "../../services/notify";
import { workUrl } from "../../services/notify";
import { accessRequestBlocks, approvalBlocks, esc } from "./blocks";
import { guard, type Install, installForOrg, slackIdFor } from "./store";
import { postAs, type SlackIdentity } from "./teammates";
import { redisKey } from "../../lib/redis";

async function orgOfUser(ctx: Ctx, userId: string) {
  const [u] = await ctx.db.select({ orgId: users.orgId }).from(users).where(eq(users.id, userId));
  return u?.orgId ?? null;
}

async function dm(ctx: Ctx, inst: Install, userId: string, text: string, blocks?: unknown[]) {
  const sid = await slackIdFor(ctx, inst, userId);
  if (!sid) return null;
  const channel = await guard(ctx, inst, () => inst.api.openDm(sid));
  return guard(ctx, inst, () => inst.api.postMessage({ channel, text, blocks }));
}

/** notifyUser(…, {slack:true}) hook. */
export const slackNotifyHook: SlackHook = async (ctx, m) => {
  const orgId = await orgOfUser(ctx, m.userId);
  if (!orgId) return;
  const inst = await installForOrg(ctx, orgId);
  if (!inst) return;
  if (m.kind === "approval" && typeof m.data?.approvalId === "string") {
    const [a] = await ctx.db.select().from(approvals).where(and(eq(approvals.id, m.data.approvalId), eq(approvals.orgId, orgId)));
    if (!a || a.approverId !== m.userId || a.status !== "pending") return;
    const [req] = await ctx.db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, a.requesterId));
    const who = req ? (req.kind === "agent" ? `${req.name} (AI teammate)` : req.name) : "Someone";
    await dm(ctx, inst, m.userId, m.subject ?? `${who} needs your approval`, approvalBlocks(approvalDto(a), who, workUrl(ctx, `approvals?id=${a.id}`)));
    return;
  }
  if (m.kind === "agent_digest" && typeof m.data?.agentId === "string") {
    const [a] = await ctx.db.select().from(agents).where(and(eq(agents.userId, m.data.agentId), eq(agents.orgId, orgId)));
    if (!a) return;
    const channel = ((a.slackIdentity ?? {}) as SlackIdentity).digestChannel;
    const text = `*${esc(m.subject ?? `${a.name} digest`)}*\n${esc(m.text)}`;
    if (channel) { await postAs(ctx, inst, a, { channel, text }); return; }
    const sid = await slackIdFor(ctx, inst, a.ownerId);
    if (!sid) return;
    const dmChannel = await guard(ctx, inst, () => inst.api.openDm(sid));
    await postAs(ctx, inst, a, { channel: dmChannel, text });
    return;
  }
  await dm(ctx, inst, m.userId, `${m.subject ? `*${esc(m.subject)}*\n` : ""}${esc(m.text)}${m.url ? `\n<${m.url}|Open in Vixi AI>` : ""}`);
};

/** DMs a document owner an access request with Share / Decline buttons (when they're a mapped Slack user). */
export async function dmAccessRequest(ctx: Ctx, inst: Install, o: { ownerId: string; id: string; requester: string; title: string; reason: string }) {
  return dm(ctx, inst, o.ownerId, `${o.requester} asked for access to ${o.title}`, accessRequestBlocks(o));
}

/** The workflows engine's `SlackSender` (services/workflows/deps.ts on ent-workflows): idempotent per idemKey. */
export interface SlackSender { post(m: { orgId: string; channel: string; threadTs?: string | null; text: string; idemKey: string }): Promise<{ ts?: string }> }
export function slackSender(ctx: Ctx): SlackSender {
  return {
    async post(m) {
      const key = redisKey("slack", "idem", m.idemKey);
      const prev = await ctx.redis.get(key);
      if (prev) return { ts: prev };
      const inst = await installForOrg(ctx, m.orgId);
      if (!inst) throw new Error("Slack isn't connected for this organization");
      const r = await guard(ctx, inst, () => inst.api.postMessage({ channel: m.channel, text: m.text, thread_ts: m.threadTs ?? undefined }));
      await ctx.redis.set(key, r.ts, "EX", 7 * 86400);
      return { ts: r.ts };
    },
  };
}
