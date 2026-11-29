// The `slack` queue's job runner: Events API callbacks, slash commands and interactions (all already verified and
// deduplicated by the routes).
import { hasPermission, type Role } from "@hermes/protocol";
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, approvals, memberships, users } from "../../db/schema";
import { approvalDto } from "../../services/approvals";
import { slackKnowledgeEvent } from "../../services/knowledge/webhooks";
import { workUrl } from "../../services/notify";
import { emitSlackEvent, type SlackTriggerEvent } from "../hooks";
import { respond } from "./api";
import { askInSlack, postEphemeralHints } from "./ask";
import { approvalBlocks, esc, HELP_TEXT, UNMAPPED_TEXT } from "./blocks";
import { publishHome } from "./home";
import { handleInteraction, type BlockActions } from "./interactions";
import type { SlackJob } from "./queue";
import { disableInstall, guard, type Install, installForTeam, mapSlackUser, sdeps } from "./store";
import { assignFromSlack, findTeammate, parseAssign, type SlackIdentity } from "./teammates";

interface SlackEvent {
  type: string; subtype?: string; user?: string; bot_id?: string; text?: string; ts?: string; thread_ts?: string; channel?: string; channel_type?: string;
  tab?: string; item?: { channel?: string; ts?: string }; reaction?: string; tokens?: { bot?: string[]; oauth?: string[] };
}

export async function runSlackJob(ctx: Ctx, job: SlackJob) {
  if (job.kind === "event") {
    const ev = (job.body.event ?? {}) as SlackEvent;
    // Lifecycle events must work even though the install is about to stop resolving.
    if (ev.type === "app_uninstalled") { await disableInstall(ctx, job.teamId, "app_uninstalled"); return; }
    if (ev.type === "tokens_revoked" && ev.tokens?.bot?.length) { await disableInstall(ctx, job.teamId, "tokens_revoked"); return; }
    const inst = await installForTeam(ctx, job.teamId);
    if (!inst) return;
    // Knowledge (E1.2): messages and membership changes in an indexed channel queue that source's incremental sync.
    await slackKnowledgeEvent(ctx, ev, inst.orgId).catch((err: unknown) => ctx.log.warn({ err: String(err) }, "slack knowledge event failed"));
    await handleEvent(ctx, inst, ev);
    return;
  }
  const inst = await installForTeam(ctx, job.teamId);
  if (job.kind === "command") {
    if (!inst) {
      if (job.body.response_url) await respond(sdeps(ctx).fetch, job.body.response_url, { response_type: "ephemeral", text: "Vixi AI for Work isn't connected to this workspace anymore. An admin can reinstall it from the Vixi AI app." }).catch(() => undefined);
      return;
    }
    await handleCommand(ctx, inst, job.body);
    return;
  }
  if (inst) await handleInteraction(ctx, inst, job.body as unknown as BlockActions);
}

async function trigger(ctx: Ctx, inst: Install, e: Omit<SlackTriggerEvent, "orgId" | "teamId" | "userId">) {
  const userId = e.slackUserId ? (await mapSlackUser(ctx, inst, e.slackUserId)).userId : null;
  await emitSlackEvent(ctx, { ...e, orgId: inst.orgId, teamId: inst.teamId, userId });
}

async function handleEvent(ctx: Ctx, inst: Install, ev: SlackEvent) {
  if (ev.type === "app_home_opened") { if (ev.tab === "home" && ev.user) await publishHome(ctx, inst, ev.user); return; }
  if (ev.type === "reaction_added") {
    await trigger(ctx, inst, { event: "reaction", channel: ev.item?.channel ?? null, slackUserId: ev.user ?? null, text: ev.reaction ?? "", ts: ev.item?.ts ?? null, threadTs: null, raw: ev as unknown as Record<string, unknown> });
    return;
  }
  const isMention = ev.type === "app_mention";
  const isDm = ev.type === "message" && ev.channel_type === "im";
  if (!isMention && !isDm) return;
  // Ignore bots (including our own teammate posts), edits and other subtypes.
  if (ev.bot_id || ev.subtype || !ev.user || ev.user === inst.botUserId || !ev.channel || !ev.ts) return;
  const text = (ev.text ?? "").replace(/<@[A-Z0-9]+>/g, "").trim();
  await trigger(ctx, inst, { event: isMention ? "mention" : "message", channel: ev.channel, slackUserId: ev.user, text, ts: ev.ts, threadTs: ev.thread_ts ?? null, raw: ev as unknown as Record<string, unknown> });
  const threadTs = isDm ? (ev.thread_ts ?? null) : (ev.thread_ts ?? ev.ts);
  const post = (t: string, blocks?: unknown[]) => guard(ctx, inst, () => inst.api.postMessage({ channel: ev.channel!, thread_ts: threadTs, text: t, blocks }));

  if (/^help$/i.test(text)) { await post(HELP_TEXT); return; }
  const assign = parseAssign(text);
  if (assign && (await findTeammate(ctx, inst.orgId, assign.name))) {
    const r = await assignFromSlack(ctx, inst, { slackUserId: ev.user, channel: ev.channel, threadTs: ev.thread_ts ?? ev.ts, name: assign.name, task: assign.task, viaCommand: false });
    if (!r.ok) await post(r.text);
    return;
  }
  const r = await askInSlack(ctx, inst, { slackUserId: ev.user, conversation: ev.channel, question: text });
  await post(r.text, r.blocks);
  await postEphemeralHints(ctx, inst, { channel: ev.channel, user: ev.user, threadTs, hints: r.ephemeralHints });
}

export async function handleCommand(ctx: Ctx, inst: Install, b: Record<string, string>) {
  const say = (payload: Record<string, unknown>) => respond(sdeps(ctx).fetch, b.response_url ?? "", { response_type: "ephemeral", ...payload });
  const raw = (b.text ?? "").trim();
  const [sub0, ...rest] = raw.split(/\s+/);
  const sub = (sub0 ?? "").toLowerCase();
  const arg = rest.join(" ").trim();
  await trigger(ctx, inst, { event: "command", channel: b.channel_id ?? null, slackUserId: b.user_id ?? null, text: raw, ts: null, threadTs: null, raw: b });
  if (!sub || sub === "help") return say({ text: HELP_TEXT });
  if (inst.killed) return say({ text: "Vixi AI is paused for your organization right now." });

  if (sub === "ask") {
    // A private reply only the asker sees: the audience is the asker alone.
    const r = await askInSlack(ctx, inst, { slackUserId: b.user_id!, conversation: b.channel_id!, question: arg, privateReply: true });
    return say({ text: r.text, blocks: r.blocks });
  }
  if (sub === "assign") {
    const [name, ...task] = arg.split(/\s+/);
    if (!name || !task.length) return say({ text: "Usage: `/vixi assign <teammate> <task>`" });
    const r = await assignFromSlack(ctx, inst, { slackUserId: b.user_id!, channel: b.channel_id!, threadTs: null, name, task: task.join(" "), viaCommand: true });
    return say({ text: r.text });
  }
  const who = await mapSlackUser(ctx, inst, b.user_id!);
  if (!who.userId) return say({ text: UNMAPPED_TEXT(inst.orgName) });
  if (sub === "approvals" || sub === "approve") {
    const rows = await ctx.db.select().from(approvals).where(and(eq(approvals.orgId, inst.orgId), eq(approvals.approverId, who.userId), eq(approvals.status, "pending"), gt(approvals.expiresAt, new Date(ctx.clock.now()))))
      .orderBy(desc(approvals.createdAt)).limit(10);
    if (!rows.length) return say({ text: "Nothing is waiting on you." });
    const names = new Map((await ctx.db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, rows.map((r) => r.requesterId))))
      .map((u) => [u.id, u.kind === "agent" ? `${u.name} (AI teammate)` : u.name]));
    const blocks = rows.flatMap((r) => [...approvalBlocks(approvalDto(r), names.get(r.requesterId) ?? "Someone", workUrl(ctx, `approvals?id=${r.id}`)), { type: "divider" }]);
    return say({ text: `${rows.length} approval(s) waiting on you`, blocks: blocks.slice(0, 50) });
  }
  if (sub === "digest") {
    const a = await findTeammate(ctx, inst.orgId, arg);
    if (!a) return say({ text: `I couldn't find a teammate called "${esc(arg)}".` });
    const [m] = await ctx.db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, inst.orgId), eq(memberships.userId, who.userId), eq(memberships.status, "active")));
    if (a.ownerId !== who.userId && !(m && hasPermission(m.role as Role, "agents.manage"))) return say({ text: "Only the teammate's owner or an admin can change where its digest goes." });
    const identity = { ...((a.slackIdentity ?? {}) as SlackIdentity), digestChannel: b.channel_id! };
    await ctx.db.update(agents).set({ slackIdentity: identity, digest: { ...(a.digest ?? { cadence: "weekly" }), channel: "slack" } }).where(eq(agents.userId, a.userId));
    return say({ text: `${esc(a.name)}'s digest will be posted in this channel.` });
  }
  // `/vixi <question>` with no subcommand: treat as ask.
  const r = await askInSlack(ctx, inst, { slackUserId: b.user_id!, conversation: b.channel_id!, question: raw, privateReply: true });
  return say({ text: r.text, blocks: r.blocks });
}
