// Proactive Teams messages registered into the platform notify hook: approval cards to the approver, teammate digests
// to the owner, other notices as text, all in the person's 1:1 chat with the bot (when they've used the app).
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, approvals, users } from "../../db/schema";
import { approvalDto } from "../../services/approvals";
import type { SlackHook } from "../../services/notify";
import { workUrl } from "../../services/notify";
import { requesterLabel } from "../chat/actions";
import { installsForOrg, orgOfUser } from "../chat/store";
import { approvalCard, attach, md } from "./cards";
import { tdeps } from "./deps";
import { sendToPerson, teammateLine } from "./events";

export const teamsNotifyHook: SlackHook = async (ctx: Ctx, m) => {
  if (!tdeps(ctx).api) return;
  const orgId = await orgOfUser(ctx, m.userId);
  if (!orgId) return;
  const [inst] = await installsForOrg(ctx, "teams", orgId);
  if (!inst || inst.killed) return;
  if (m.kind === "approval" && typeof m.data?.approvalId === "string") {
    const [a] = await ctx.db.select().from(approvals).where(and(eq(approvals.id, m.data.approvalId), eq(approvals.orgId, orgId)));
    if (!a || a.approverId !== m.userId || a.status !== "pending") return;
    const [req] = await ctx.db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, a.requesterId));
    await sendToPerson(ctx, inst, m.userId, { text: m.subject ?? "Approval needed", ...attach(approvalCard(approvalDto(a), requesterLabel(req), workUrl(ctx, `approvals?id=${a.id}`))) });
    return;
  }
  if (m.kind === "agent_digest" && typeof m.data?.agentId === "string") {
    const [a] = await ctx.db.select().from(agents).where(and(eq(agents.userId, m.data.agentId), eq(agents.orgId, orgId)));
    if (!a) return;
    await sendToPerson(ctx, inst, a.ownerId, { text: teammateLine(a, `**${md(m.subject ?? `${a.name} digest`)}**\n\n${md(m.text)}`), textFormat: "markdown" });
    return;
  }
  await sendToPerson(ctx, inst, m.userId, { text: `${m.subject ? `**${md(m.subject)}**\n\n` : ""}${md(m.text)}${m.url ? `\n\n[Open in Vixi AI](${m.url})` : ""}`, textFormat: "markdown" });
};
