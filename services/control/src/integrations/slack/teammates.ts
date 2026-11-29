// AI teammates in Slack: "@Vixi ask Penny to …" / `/vixi assign Penny …` → agent_tasks (source 'slack'); each
// teammate posts with its own name and icon (chat:write.customize); its reply lands in the thread when the task ends.
import { and, eq, ilike, ne } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, users } from "../../db/schema";
import { type AgentRow, createTask, type TaskRow } from "../../services/agents";
import { esc, UNMAPPED_TEXT } from "./blocks";
import { guard, type Install, installForOrg, mapSlackUser } from "./store";

export interface SlackIdentity { username?: string; iconUrl?: string; iconEmoji?: string; digestChannel?: string }
export interface SlackTaskRef { teamId: string; channel: string; threadTs: string; requesterSlackId: string }

/** "ask Penny to send the invoice" / "assign Penny send the invoice" / "Penny, send the invoice". */
export function parseAssign(text: string): { name: string; task: string } | null {
  const t = text.replace(/<@[A-Z0-9]+>/g, "").trim();
  const m = /^ask\s+(.{1,60}?)\s+to\s+([\s\S]+)$/i.exec(t) ?? /^assign\s+(\S{1,60})\s+([\s\S]+)$/i.exec(t) ?? /^([\p{L}][\p{L}\p{N}_-]{0,40})[,:]\s+([\s\S]+)$/u.exec(t);
  if (!m) return null;
  return { name: m[1]!.trim().replace(/^@/, ""), task: m[2]!.trim() };
}

export async function findTeammate(ctx: Ctx, orgId: string, name: string): Promise<AgentRow | null> {
  const rows = await ctx.db.select().from(agents).where(and(eq(agents.orgId, orgId), ilike(agents.name, name.replace(/[%_\\]/g, (c) => `\\${c}`)), ne(agents.stage, "retired")));
  return rows.length === 1 ? rows[0]! : null;
}

export function identityOf(a: Pick<AgentRow, "name" | "avatar" | "slackIdentity">): { username: string; icon_url?: string; icon_emoji?: string } {
  const id = (a.slackIdentity ?? {}) as SlackIdentity;
  const icon = id.iconUrl ?? (a.avatar && /^https:\/\//.test(a.avatar) ? a.avatar : undefined);
  return { username: (id.username ?? a.name).slice(0, 80), ...(icon ? { icon_url: icon } : { icon_emoji: id.iconEmoji ?? ":robot_face:" }) };
}

/** Posts as the teammate (its own name and icon). */
export async function postAs(ctx: Ctx, inst: Install, a: AgentRow, p: { channel: string; text: string; thread_ts?: string | null; blocks?: unknown[] }) {
  return guard(ctx, inst, () => inst.api.postMessage({ ...p, ...identityOf(a) }));
}

/** Creates the task and acknowledges in the thread as the teammate. Returns a reply for the requester on failure. */
export async function assignFromSlack(ctx: Ctx, inst: Install, o: { slackUserId: string; channel: string; threadTs: string | null; name: string; task: string; viaCommand: boolean }): Promise<{ ok: boolean; text: string; task?: TaskRow }> {
  if (inst.killed) return { ok: false, text: "Vixi AI is paused for your organization right now." };
  const who = await mapSlackUser(ctx, inst, o.slackUserId);
  if (!who.userId) return { ok: false, text: UNMAPPED_TEXT(inst.orgName) };
  const a = await findTeammate(ctx, inst.orgId, o.name);
  if (!a) return { ok: false, text: `I couldn't find a teammate called "${esc(o.name)}". Teammates in your organization are listed in the Vixi AI app.` };
  const [requester] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, who.userId));
  let threadTs = o.threadTs;
  if (!threadTs) {
    // A slash command has no message to thread under: the teammate starts one.
    const root = await postAs(ctx, inst, a, { channel: o.channel, text: `${esc(requester?.name ?? "Someone")} asked me: ${esc(o.task.slice(0, 2500))}` });
    threadTs = root.ts;
  }
  const slack: SlackTaskRef = { teamId: inst.teamId, channel: o.channel, threadTs, requesterSlackId: o.slackUserId };
  const task = await createTask(ctx, a, {
    title: o.task.split("\n")[0]!.slice(0, 200), input: { details: o.task.slice(0, 20_000), slack }, source: "slack", requestedBy: who.userId,
    actor: `slack:${inst.teamId}:${o.slackUserId}`,
  });
  const queued = !["shadow", "supervised", "autonomous"].includes(a.stage);
  await postAs(ctx, inst, a, { channel: o.channel, thread_ts: threadTs, text: queued ? "Got it. I'm paused right now, so this waits until my owner resumes me." : "On it. I'll reply here when it's done." });
  return { ok: true, text: `Assigned to ${a.name}.`, task };
}

/** Task listener: posts the teammate's result in the original Slack thread. */
export async function replyInThread(ctx: Ctx, t: TaskRow) {
  if (t.source !== "slack" || t.proposal) return;
  const ref = (t.input as { slack?: SlackTaskRef }).slack;
  if (!ref?.channel || !ref.threadTs) return;
  const inst = await installForOrg(ctx, t.orgId);
  if (!inst || inst.teamId !== ref.teamId) return;
  const [a] = await ctx.db.select().from(agents).where(eq(agents.userId, t.agentId));
  if (!a) return;
  const result = (t.result ?? {}) as { summary?: string; lastError?: string; cancelledBy?: string };
  const text = t.status === "done"
    ? result.summary ? `<@${ref.requesterSlackId}> Done: ${esc(result.summary)}` : `<@${ref.requesterSlackId}> Done with "${esc(t.title)}".`
    : t.status === "failed"
      ? `<@${ref.requesterSlackId}> I couldn't finish "${esc(t.title)}"${result.summary ? `: ${esc(result.summary)}` : "."} My owner has been told.`
      : `<@${ref.requesterSlackId}> "${esc(t.title)}" was cancelled${result.cancelledBy ? ` (${esc(result.cancelledBy)})` : ""}.`;
  // A channel may be public and the result may hold what only the requester may see (the teammate reads ACL'd spaces
  // on their behalf): outside a direct message the thread only gets a pointer, and the result goes to the requester's DM.
  if (t.status === "done" && result.summary && !ref.channel.startsWith("D") && ref.requesterSlackId) {
    try {
      const dm = await guard(ctx, inst, () => inst.api.openDm(ref.requesterSlackId));
      await postAs(ctx, inst, a, { channel: dm, text: `Done with "${esc(t.title)}": ${esc(result.summary)}` });
      await postAs(ctx, inst, a, { channel: ref.channel, thread_ts: ref.threadTs, text: `<@${ref.requesterSlackId}> Done with "${esc(t.title)}". I sent you the result in a direct message.` });
      return;
    } catch { /* DM not possible: fall through to a pointer without the content */ }
    await postAs(ctx, inst, a, { channel: ref.channel, thread_ts: ref.threadTs, text: `<@${ref.requesterSlackId}> Done with "${esc(t.title)}". Open Vixi AI to see the result.` });
    return;
  }
  await postAs(ctx, inst, a, { channel: ref.channel, thread_ts: ref.threadTs, text });
}
