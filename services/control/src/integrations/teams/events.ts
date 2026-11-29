// Teams activities (already verified by routes.ts): messages in 1:1 chats, group chats and channels (queued), card
// actions (`adaptiveCard/action` invokes, answered synchronously), and conversation updates (service URL, 1:1 refs).
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, chatInstalls, chatUsers, users } from "../../db/schema";
import { type AgentRow, createTask, type TaskRow } from "../../services/agents";
import { chatAction, pendingApprovalsFor } from "../chat/actions";
import { askerPrincipal, audienceOf, chatAnswer, cleanText, type ConversationKind, PAUSED_TEXT, unmappedText } from "../chat/ask";
import type { ChatJob } from "../chat/queue";
import { type ChatInstall, type ChatPerson, chatUserFor, installFor, MAP_TTL_MS, type MappedChatUser, mapChatUser } from "../chat/store";
import { findTeammate, parseAssign } from "../slack/teammates";
import type { Activity, TeamsAccount } from "./api";
import { accessRequestCard, answerCard, approvalCard, attach, HELP_TEXT, hintCard, type Json, md } from "./cards";
import { tdeps } from "./deps";

export interface TeamsTaskRef { tenantId: string; serviceUrl: string; conversationId: string; replyToId: string | null; requesterTeamsId: string; requesterName: string }

export const tenantOf = (a: Activity) => (a.conversation?.tenantId ?? a.channelData?.tenant?.id ?? "").toLowerCase() || null;
const NOT_CONNECTED = "Vixi AI for Work isn't connected for your organization yet. An admin can connect it in the Vixi AI app under Admin › Microsoft Teams.";

export function personOf(inst: Pick<ChatInstall, "externalId">, m: TeamsAccount, dmRef?: Record<string, string>): ChatPerson {
  const otherTenant = !!m.tenantId && m.tenantId.toLowerCase() !== inst.externalId;
  return {
    chatUserId: m.aadObjectId ?? m.objectId ?? m.id, email: m.email ?? m.userPrincipalName ?? null, platformUserId: m.id,
    isBot: m.id.startsWith("28:"), external: otherTenant || ["guest", "anonymous"].includes((m.userRole ?? "").toLowerCase()), ...(dmRef ? { dmRef } : {}),
  };
}

function api(ctx: Ctx) {
  const a = tdeps(ctx).api;
  if (!a) throw new Error("Teams isn't configured");
  return a;
}

/** The sender as an org person: the cached mapping when fresh, else their roster entry (email + tenant + role). */
async function mapSender(ctx: Ctx, inst: ChatInstall, a: Activity): Promise<MappedChatUser> {
  const from = a.from;
  const none: MappedChatUser = { userId: null, email: null, isBot: false, external: false, platformUserId: null };
  if (!from?.id || !from.aadObjectId) return none;
  const dmRef = a.conversation?.conversationType === "personal" && a.serviceUrl ? { conversationId: a.conversation.id, serviceUrl: a.serviceUrl } : undefined;
  const [c] = await ctx.db.select().from(chatUsers).where(and(eq(chatUsers.platform, "teams"), eq(chatUsers.orgId, inst.orgId), eq(chatUsers.chatUserId, from.aadObjectId)));
  if (c?.email && ctx.clock.now() - c.updatedAt.getTime() < MAP_TTL_MS) {
    return mapChatUser(ctx, "teams", inst.orgId, { chatUserId: from.aadObjectId, platformUserId: from.id, ...(dmRef ? { dmRef } : {}) });
  }
  const m = await api(ctx).member(a.serviceUrl!, a.conversation!.id, from.id).catch(() => null);
  if (!m) return none;
  return mapChatUser(ctx, "teams", inst.orgId, personOf(inst, { ...m, aadObjectId: m.aadObjectId ?? from.aadObjectId }, dmRef));
}

async function rememberServiceUrl(ctx: Ctx, inst: ChatInstall, serviceUrl: string | undefined) {
  if (!serviceUrl || inst.serviceUrl === serviceUrl) return;
  await ctx.db.update(chatInstalls).set({ serviceUrl, updatedAt: new Date(ctx.clock.now()) }).where(and(eq(chatInstalls.platform, "teams"), eq(chatInstalls.externalId, inst.externalId)));
  inst.serviceUrl = serviceUrl;
}

/** Posts into the conversation: in a channel, in the message's thread. */
function postTo(ctx: Ctx, a: Activity, activity: Json) {
  const conv = a.conversation!.id;
  return a.conversation?.conversationType === "channel" && a.id ? api(ctx).reply(a.serviceUrl!, conv, a.id, activity) : api(ctx).send(a.serviceUrl!, conv, activity);
}
const say = (t: string): Json => ({ text: t, textFormat: "markdown" });

/** Sends to a person's 1:1 chat with the bot (opening it when needed). false when they never used the app. */
export async function sendToPerson(ctx: Ctx, inst: ChatInstall, userId: string, activity: Json): Promise<boolean> {
  const row = await chatUserFor(ctx, "teams", inst.orgId, userId);
  if (!row) return false;
  let ref = row.dmRef as { conversationId?: string; serviceUrl?: string } | null;
  const serviceUrl = ref?.serviceUrl ?? inst.serviceUrl;
  if (!ref?.conversationId) {
    if (!row.platformUserId || !serviceUrl) return false;
    const conversationId = await api(ctx).openDm(serviceUrl, inst.externalId, row.platformUserId);
    ref = { conversationId, serviceUrl };
    await ctx.db.update(chatUsers).set({ dmRef: ref as Record<string, string> }).where(and(eq(chatUsers.platform, "teams"), eq(chatUsers.orgId, inst.orgId), eq(chatUsers.chatUserId, row.chatUserId)));
  }
  await api(ctx).send(ref.serviceUrl ?? serviceUrl!, ref.conversationId!, activity);
  return true;
}

export async function runTeamsJob(ctx: Ctx, job: ChatJob) {
  const a = job.body as unknown as Activity;
  const tenant = tenantOf(a);
  if (!tenant) return;
  const inst = await installFor(ctx, "teams", tenant);
  if (a.type === "conversationUpdate" || a.type === "installationUpdate") { if (inst) await rememberServiceUrl(ctx, inst, a.serviceUrl); return; }
  if (a.type !== "message" || !a.conversation?.id || !a.serviceUrl) return;
  if (a.from?.id?.startsWith("28:")) return; // bots, including ourselves
  if (!inst) { await postTo(ctx, a, say(NOT_CONNECTED)).catch(() => undefined); return; }
  await rememberServiceUrl(ctx, inst, a.serviceUrl);
  if (inst.killed) { await postTo(ctx, a, say(PAUSED_TEXT)); return; }
  const text = cleanText(a.text ?? "");
  const who = await mapSender(ctx, inst, a);
  const kind: ConversationKind = a.conversation.conversationType === "channel" ? "channel" : a.conversation.conversationType === "groupChat" ? "group" : "dm";

  if (!text || /^help$/i.test(text)) { await postTo(ctx, a, say(HELP_TEXT)); return; }
  if (!who.userId) { await postTo(ctx, a, say(unmappedText("teams", inst.orgName))); return; }
  if (/^approvals?$/i.test(text)) {
    const rows = await pendingApprovalsFor(ctx, inst.orgId, who.userId);
    if (!rows.length) { await postTo(ctx, a, say("Nothing is waiting on you.")); return; }
    // Approval cards only go to the approver's own 1:1 chat.
    for (const r of rows) await sendToPerson(ctx, inst, who.userId, attach(approvalCard(r.dto, r.who, r.url)));
    if (kind !== "dm") await postTo(ctx, a, say("I sent what's waiting on you to our 1:1 chat."));
    return;
  }
  const assign = parseAssign(text);
  if (assign && (await findTeammate(ctx, inst.orgId, assign.name))) { await assignFromTeams(ctx, inst, a, who.userId, assign.name, assign.task); return; }

  const asker = await askerPrincipal(ctx, "teams", inst.orgId, inst.orgName, who.userId);
  if (typeof asker === "string") { await postTo(ctx, a, say(asker)); return; }
  let members: MappedChatUser[] = [];
  if (kind !== "dm") {
    const rosterId = kind === "channel" ? a.channelData?.team?.id : a.conversation.id;
    if (!rosterId) { await postTo(ctx, a, say("I can't see who's in this conversation, so I can't share company knowledge here. Message me 1:1 instead.")); return; }
    const roster = await api(ctx).members(a.serviceUrl, rosterId);
    members = [];
    for (const m of roster) members.push(await mapChatUser(ctx, "teams", inst.orgId, personOf(inst, m)));
  }
  const aud = await audienceOf(ctx, "teams", inst.orgId, asker, kind, members);
  if ("refuse" in aud) { await postTo(ctx, a, say(aud.refuse)); return; }
  const r = await chatAnswer(ctx, { platform: "teams", orgId: inst.orgId, orgName: inst.orgName, asker, audience: aud, question: text, actor: `teams:${inst.externalId}:${a.from?.aadObjectId}` });
  if (typeof r === "string") { await postTo(ctx, a, say(r)); return; }
  await postTo(ctx, a, { text: r.result.answer_md.slice(0, 200), ...attach(answerCard(r.result, { answerKey: r.key, hints: r.inlineHints, canSave: r.canSave })) });
  // Restricted hints never go to the channel: only to the asker, 1:1.
  if (r.askerHints.length) await sendToPerson(ctx, inst, who.userId, attach(hintCard(r.askerHints))).catch(() => undefined);
}

// ---- teammates
export const teammateLine = (a: Pick<AgentRow, "name">, t: string) => `**${md(a.name)}** (AI teammate): ${t}`;

async function assignFromTeams(ctx: Ctx, inst: ChatInstall, a: Activity, requesterId: string, name: string, task: string) {
  const agent = await findTeammate(ctx, inst.orgId, name);
  if (!agent) { await postTo(ctx, a, say(`I couldn't find a teammate called "${md(name)}".`)); return; }
  const [requester] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, requesterId));
  const ref: TeamsTaskRef = {
    tenantId: inst.externalId, serviceUrl: a.serviceUrl!, conversationId: a.conversation!.id, replyToId: a.conversation?.conversationType === "channel" ? a.id ?? null : null,
    requesterTeamsId: a.from!.id, requesterName: requester?.name ?? a.from?.name ?? "there",
  };
  await createTask(ctx, agent, {
    title: task.split("\n")[0]!.slice(0, 200), input: { details: task.slice(0, 20_000), teams: ref }, source: "teams", requestedBy: requesterId,
    actor: `teams:${inst.externalId}:${a.from?.aadObjectId}`,
  });
  const acting = ["shadow", "supervised", "autonomous"].includes(agent.stage);
  await postTo(ctx, a, say(teammateLine(agent, acting ? "On it. I'll reply here when it's done." : "Got it. I'm paused right now, so this waits until my owner resumes me.")));
}

/** Task listener: the teammate's result in the original conversation / thread, mentioning the requester. */
export async function replyInTeams(ctx: Ctx, t: TaskRow) {
  if (t.source !== "teams" || t.proposal) return;
  const ref = (t.input as { teams?: TeamsTaskRef }).teams;
  if (!ref?.conversationId || !tdeps(ctx).api) return;
  const inst = await installFor(ctx, "teams", ref.tenantId);
  if (!inst || inst.orgId !== t.orgId) return;
  const [agent] = await ctx.db.select().from(agents).where(eq(agents.userId, t.agentId));
  if (!agent) return;
  const result = (t.result ?? {}) as { summary?: string; cancelledBy?: string };
  const at = `<at>${md(ref.requesterName)}</at>`;
  const body = t.status === "done" ? (result.summary ? `${at} Done: ${md(result.summary)}` : `${at} Done with "${md(t.title)}".`)
    : t.status === "failed" ? `${at} I couldn't finish "${md(t.title)}"${result.summary ? `: ${md(result.summary)}` : "."} My owner has been told.`
      : `${at} "${md(t.title)}" was cancelled${result.cancelledBy ? ` (${md(result.cancelledBy)})` : ""}.`;
  const activity = { text: teammateLine(agent, body), textFormat: "markdown", entities: [{ type: "mention", text: at, mentioned: { id: ref.requesterTeamsId, name: ref.requesterName } }] };
  if (ref.replyToId) await api(ctx).reply(ref.serviceUrl, ref.conversationId, ref.replyToId, activity);
  else await api(ctx).send(ref.serviceUrl, ref.conversationId, activity);
}

// ---- card actions (Action.Execute → invoke `adaptiveCard/action`), answered in the HTTP response
export type InvokeResponse = { statusCode: number; type: string; value: unknown };
const message = (t: string): InvokeResponse => ({ statusCode: 200, type: "application/vnd.microsoft.activity.message", value: t });

export async function handleInvoke(ctx: Ctx, a: Activity): Promise<InvokeResponse> {
  const v = (a.value ?? {}) as { action?: { type?: string; verb?: string; data?: { value?: unknown } } };
  if (a.name !== "adaptiveCard/action" || v.action?.type !== "Action.Execute") return { statusCode: 200, type: "application/vnd.microsoft.activity.message", value: "" };
  const tenant = tenantOf(a);
  const inst = tenant ? await installFor(ctx, "teams", tenant) : null;
  if (!inst) return message(NOT_CONNECTED);
  await rememberServiceUrl(ctx, inst, a.serviceUrl);
  const who = await mapSender(ctx, inst, a);
  const out = await chatAction(ctx, {
    platform: "teams", orgId: inst.orgId, orgName: inst.orgName, killed: inst.killed, userId: who.userId,
    verb: String(v.action.verb ?? ""), value: String(v.action.data?.value ?? "").slice(0, 200), actor: `teams:${inst.externalId}:${a.from?.aadObjectId ?? "unknown"}`,
  });
  if (out.kind === "approval") return { statusCode: 200, type: "application/vnd.microsoft.card.adaptive", value: approvalCard(out.approval, out.who, out.url, out.text) };
  if (out.kind === "access_requested" && out.notice) await sendToPerson(ctx, inst, out.notice.ownerId, attach(accessRequestCard(out.notice))).catch(() => undefined);
  return message(out.text);
}
