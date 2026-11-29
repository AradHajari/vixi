// Proactive Google Chat messages registered into the platform notify hook: approval cards to the approver, teammate
// digests to the owner and other notices, in the person's DM with the app (known once they've messaged it).
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, approvals, users } from "../../db/schema";
import { approvalDto } from "../../services/approvals";
import type { SlackHook } from "../../services/notify";
import { workUrl } from "../../services/notify";
import { requesterLabel } from "../chat/actions";
import { installsForOrg, orgOfUser } from "../chat/store";
import { approvalCard } from "./cards";
import { gdeps } from "./deps";
import { sendToPerson, teammateLine } from "./events";

export const gchatNotifyHook: SlackHook = async (ctx: Ctx, m) => {
  if (!gdeps(ctx).api) return;
  const orgId = await orgOfUser(ctx, m.userId);
  if (!orgId) return;
  const [inst] = await installsForOrg(ctx, "gchat", orgId);
  if (!inst || inst.killed) return;
  if (m.kind === "approval" && typeof m.data?.approvalId === "string") {
    const [a] = await ctx.db.select().from(approvals).where(and(eq(approvals.id, m.data.approvalId), eq(approvals.orgId, orgId)));
    if (!a || a.approverId !== m.userId || a.status !== "pending") return;
    const [req] = await ctx.db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, a.requesterId));
    await sendToPerson(ctx, inst, m.userId, approvalCard(approvalDto(a), requesterLabel(req), workUrl(ctx, `approvals?id=${a.id}`)));
    return;
  }
  if (m.kind === "agent_digest" && typeof m.data?.agentId === "string") {
    const [a] = await ctx.db.select().from(agents).where(and(eq(agents.userId, m.data.agentId), eq(agents.orgId, orgId)));
    if (!a) return;
    await sendToPerson(ctx, inst, a.ownerId, { text: teammateLine(a, `*${m.subject ?? `${a.name} digest`}*\n${m.text}`).slice(0, 4000) });
    return;
  }
  await sendToPerson(ctx, inst, m.userId, { text: `${m.subject ? `*${m.subject}*\n` : ""}${m.text}${m.url ? `\n${m.url}` : ""}`.slice(0, 4000) });
};
