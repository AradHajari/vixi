// App Home: pending approvals, my teammates (with proposals to review), recent answers.
import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, agentTasks, approvals, users } from "../../db/schema";
import { approvalDto } from "../../services/approvals";
import { workUrl } from "../../services/notify";
import { approvalBlocks, type Block, button, context, esc, linkButton, section, UNMAPPED_TEXT } from "./blocks";
import { guard, type Install, mapSlackUser } from "./store";
import { redisKey } from "../../lib/redis";

export async function homeView(ctx: Ctx, inst: Install, slackUserId: string): Promise<Block[]> {
  const who = await mapSlackUser(ctx, inst, slackUserId);
  const blocks: Block[] = [{ type: "header", text: { type: "plain_text", text: "Vixi AI for Work" } }];
  if (!who.userId) return [...blocks, section(UNMAPPED_TEXT(inst.orgName))];
  const userId = who.userId;
  const now = new Date(ctx.clock.now());

  // Pending approvals routed to me.
  const pend = await ctx.db.select().from(approvals).where(and(eq(approvals.orgId, inst.orgId), eq(approvals.approverId, userId), eq(approvals.status, "pending"), gt(approvals.expiresAt, now)))
    .orderBy(desc(approvals.createdAt)).limit(10);
  blocks.push({ type: "header", text: { type: "plain_text", text: `Waiting on you (${pend.length})` } });
  if (!pend.length) blocks.push(context("Nothing needs your approval."));
  const names = new Map((pend.length ? await ctx.db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, pend.map((p) => p.requesterId))) : [])
    .map((u) => [u.id, u.kind === "agent" ? `${u.name} (AI teammate)` : u.name]));
  for (const a of pend) blocks.push(...approvalBlocks(approvalDto(a), names.get(a.requesterId) ?? "Someone", workUrl(ctx, `approvals?id=${a.id}`)), { type: "divider" });

  // My teammates and their proposals.
  const mine = await ctx.db.select().from(agents).where(and(eq(agents.orgId, inst.orgId), eq(agents.ownerId, userId), sql`${agents.stage} <> 'retired'`)).orderBy(agents.name).limit(20);
  blocks.push({ type: "header", text: { type: "plain_text", text: "My teammates" } });
  if (!mine.length) blocks.push(context("You don't own any AI teammates yet. Create one in the Vixi AI app."));
  for (const a of mine) {
    const [c] = await ctx.db.select({ open: sql<number>`count(*) filter (where ${agentTasks.status} in ('queued','running'))::int` }).from(agentTasks)
      .where(and(eq(agentTasks.agentId, a.userId), isNull(agentTasks.proposal)));
    blocks.push({ type: "section", text: { type: "mrkdwn", text: `*${esc(a.name)}* · ${a.stage} · ${c?.open ?? 0} open task(s)` }, accessory: linkButton("Open", workUrl(ctx, `teammates/${a.userId}`), `open_teammate_${a.userId}`.slice(0, 250)) });
    const props = await ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, a.userId), isNotNull(agentTasks.proposal), isNull(agentTasks.accepted)))
      .orderBy(desc(agentTasks.createdAt)).limit(3);
    for (const p of props) {
      const pr = p.proposal as { action?: string; reason?: string };
      blocks.push(context(`Proposal: \`${esc(pr.action ?? p.title)}\`${pr.reason ? ` · ${esc(pr.reason.slice(0, 200))}` : ""}`),
        { type: "actions", block_id: `proposal:${p.id}`, elements: [button("Accept", "proposal_accept", `${a.userId}:${p.id}`, "primary"), button("Reject", "proposal_reject", `${a.userId}:${p.id}`, "danger")] });
    }
  }

  // Recent answers.
  const recent = (await ctx.redis.lrange(redisKey("slack", "recent", userId), 0, 9)).map((x) => JSON.parse(x) as { q: string; sources: number; at: string });
  blocks.push({ type: "header", text: { type: "plain_text", text: "Recent answers" } });
  blocks.push(context(recent.length ? recent.map((r) => `• ${esc(r.q)} (${r.sources} source${r.sources === 1 ? "" : "s"}, ${r.at.slice(0, 10)})`).join("\n") : "Ask me something with @Vixi or in a DM."));
  return blocks.slice(0, 100);
}

export async function publishHome(ctx: Ctx, inst: Install, slackUserId: string) {
  const blocks = await homeView(ctx, inst, slackUserId);
  await guard(ctx, inst, () => inst.api.publishHome(slackUserId, blocks));
}
