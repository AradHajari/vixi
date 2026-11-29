// Google Chat events (already verified by routes.ts): messages in DMs, group chats and spaces (queued; replies go
// through the Chat API), card clicks (answered synchronously), added / removed from a space.
// The org is found from the sender's email domain: one of the org's verified domains with Google Chat connected.
import { and, eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { agents, chatInstalls, chatUsers } from "../../db/schema";
import { type AgentRow, createTask, type TaskRow } from "../../services/agents";
import { chatAction, pendingApprovalsFor } from "../chat/actions";
import { askerPrincipal, audienceOf, chatAnswer, cleanText, type ConversationKind, PAUSED_TEXT, unmappedText } from "../chat/ask";
import type { ChatJob } from "../chat/queue";
import { type ChatInstall, chatUserFor, installFor, installsForOrg, type MappedChatUser, mapChatUser } from "../chat/store";
import { findTeammate, parseAssign } from "../slack/teammates";
import { type ChatEvent, SPACE_RE, USER_RE } from "./api";
import { accessRequestCard, answerCard, approvalCard, HELP_TEXT, hintCard, type Json } from "./cards";
import { gdeps } from "./deps";

export interface GChatTaskRef { space: string; thread: string | null; requester: string; domain: string }
const NOT_CONNECTED = "Vixi AI for Work isn't connected for your organization yet. An admin can connect it in the Vixi AI app under Admin › Google Chat.";

const domainOf = (email: string | undefined) => (email?.split("@")[1] ?? "").toLowerCase();
function api(ctx: Ctx) {
  const a = gdeps(ctx).api;
  if (!a) throw new Error("Google Chat isn't configured");
  return a;
}
export const kindOf = (e: ChatEvent): ConversationKind =>
  e.space?.spaceType === "DIRECT_MESSAGE" || e.space?.type === "DM" || e.space?.singleUserBotDm ? "dm" : e.space?.spaceType === "GROUP_CHAT" ? "group" : "channel";

/** The install for the event's sender (their email domain). */
export async function installOf(ctx: Ctx, e: ChatEvent): Promise<ChatInstall | null> {
  const d = domainOf(e.user?.email);
  if (!d) return null;
  const inst = await installFor(ctx, "gchat", d);
  if (inst && e.user?.domainId && inst.customerId !== e.user.domainId) {
    // Remember the Workspace customer: members of a space with the same customer are colleagues (maybe unmapped).
    await ctx.db.update(chatInstalls).set({ customerId: e.user.domainId, updatedAt: new Date(ctx.clock.now()) }).where(and(eq(chatInstalls.platform, "gchat"), eq(chatInstalls.orgId, inst.orgId)));
    inst.customerId = e.user.domainId;
  }
  return inst;
}

async function orgDomains(ctx: Ctx, orgId: string) { return (await installsForOrg(ctx, "gchat", orgId)).map((i) => i.externalId); }

export async function mapSender(ctx: Ctx, inst: ChatInstall, e: ChatEvent): Promise<MappedChatUser> {
  const u = e.user;
  if (!u?.name || !USER_RE.test(u.name)) return { userId: null, email: null, isBot: false, external: false, platformUserId: null };
  const domains = await orgDomains(ctx, inst.orgId);
  const dm = kindOf(e) === "dm" && e.space?.name && SPACE_RE.test(e.space.name);
  return mapChatUser(ctx, "gchat", inst.orgId, {
    chatUserId: u.name, email: u.email ?? null, isBot: u.type === "BOT", external: !domains.includes(domainOf(u.email)),
    ...(dm ? { dmRef: { space: e.space!.name } } : {}),
  }, { allowedDomains: domains });
}

const say = (t: string): Json => ({ text: t.slice(0, 4000) });

/** Sends to a person's DM with the app (known once they've messaged it). */
export async function sendToPerson(ctx: Ctx, inst: Pick<ChatInstall, "orgId">, userId: string, msg: Json): Promise<boolean> {
  const row = await chatUserFor(ctx, "gchat", inst.orgId, userId);
  const space = (row?.dmRef as { space?: string } | null)?.space;
  if (!space) return false;
  await api(ctx).createMessage(space, msg);
  return true;
}

export async function runGChatJob(ctx: Ctx, job: ChatJob) {
  const e = job.body as unknown as ChatEvent;
  if (e.type !== "MESSAGE" || !e.space?.name || !SPACE_RE.test(e.space.name) || e.user?.type === "BOT") return;
  const space = e.space.name;
  const thread = e.message?.thread?.name ?? null;
  const inst = await installOf(ctx, e);
  const post = (msg: Json, privateTo?: string | null) => api(ctx).createMessage(space, msg, { thread, privateTo: privateTo ?? null });
  if (!inst) { await post(say(NOT_CONNECTED)).catch(() => undefined); return; }
  if (inst.killed) { await post(say(PAUSED_TEXT)); return; }
  const who = await mapSender(ctx, inst, e);
  const kind = kindOf(e);
  const text = cleanText(e.message?.argumentText ?? e.message?.text ?? "");
  if (!text || /^help$/i.test(text)) { await post(say(HELP_TEXT)); return; }
  if (!who.userId) { await post(say(unmappedText("gchat", inst.orgName))); return; }
  if (/^approvals?$/i.test(text)) {
    const rows = await pendingApprovalsFor(ctx, inst.orgId, who.userId);
    if (!rows.length) { await post(say("Nothing is waiting on you.")); return; }
    if (kind !== "dm") {
      // Approval cards go only to the approver: privately here.
      for (const r of rows) await post(approvalCard(r.dto, r.who, r.url), e.user!.name);
      return;
    }
    for (const r of rows) await post(approvalCard(r.dto, r.who, r.url));
    return;
  }
  const assign = parseAssign(text);
  if (assign && (await findTeammate(ctx, inst.orgId, assign.name))) { await assignFromChat(ctx, inst, e, who.userId, assign.name, assign.task); return; }

  const asker = await askerPrincipal(ctx, "gchat", inst.orgId, inst.orgName, who.userId);
  if (typeof asker === "string") { await post(say(asker)); return; }
  const members: MappedChatUser[] = [];
  if (kind !== "dm") {
    const domains = await orgDomains(ctx, inst.orgId);
    for (const m of await api(ctx).members(space)) {
      const u = m.member;
      if (!u?.name || !USER_RE.test(u.name) || (m.state && m.state !== "JOINED")) continue;
      // Mapped people are known from their own messages; an unknown member of the same Workspace customer is a
      // colleague (org-wide content only); anyone else is external.
      const colleague = !!inst.customerId && u.domainId === inst.customerId;
      const mapped = await mapChatUser(ctx, "gchat", inst.orgId, { chatUserId: u.name, isBot: u.type === "BOT" }, { allowedDomains: domains });
      members.push(mapped.userId || mapped.isBot || colleague ? mapped : { ...mapped, external: true });
    }
    if (e.space.externalUserAllowed && members.some((m) => !m.userId && !m.isBot)) {
      await post(say("This space allows people outside your organization, so I can't share company knowledge here. Message me directly instead."));
      return;
    }
  }
  const aud = await audienceOf(ctx, "gchat", inst.orgId, asker, kind, members);
  if ("refuse" in aud) { await post(say(aud.refuse)); return; }
  const r = await chatAnswer(ctx, { platform: "gchat", orgId: inst.orgId, orgName: inst.orgName, asker, audience: aud, question: text, actor: `gchat:${domainOf(e.user?.email)}:${e.user?.name}` });
  if (typeof r === "string") { await post(say(r)); return; }
  await post(answerCard(r.result, { answerKey: r.key, hints: r.inlineHints, canSave: r.canSave }));
  // Restricted hints only to the asker: a private message in the space.
  if (r.askerHints.length) await post(hintCard(r.askerHints), e.user!.name).catch(() => undefined);
}

// ---- teammates
export const teammateLine = (a: Pick<AgentRow, "name">, t: string) => `*${a.name}* (AI teammate): ${t}`;

async function assignFromChat(ctx: Ctx, inst: ChatInstall, e: ChatEvent, requesterId: string, name: string, task: string) {
  const agent = await findTeammate(ctx, inst.orgId, name);
  const thread = e.message?.thread?.name ?? null;
  if (!agent) { await api(ctx).createMessage(e.space!.name, say(`I couldn't find a teammate called "${name}".`), { thread }); return; }
  const ref: GChatTaskRef = { space: e.space!.name, thread, requester: e.user!.name, domain: inst.externalId };
  await createTask(ctx, agent, {
    title: task.split("\n")[0]!.slice(0, 200), input: { details: task.slice(0, 20_000), gchat: ref }, source: "gchat", requestedBy: requesterId,
    actor: `gchat:${inst.externalId}:${e.user!.name}`,
  });
  const acting = ["shadow", "supervised", "autonomous"].includes(agent.stage);
  await api(ctx).createMessage(e.space!.name, say(teammateLine(agent, acting ? "On it. I'll reply in this thread when it's done." : "Got it. I'm paused right now, so this waits until my owner resumes me.")), { thread });
}

/** Task listener: the teammate's result in the original thread, mentioning the requester. */
export async function replyInChat(ctx: Ctx, t: TaskRow) {
  if (t.source !== "gchat" || t.proposal) return;
  const ref = (t.input as { gchat?: GChatTaskRef }).gchat;
  if (!ref?.space || !SPACE_RE.test(ref.space) || !gdeps(ctx).api) return;
  const inst = await installFor(ctx, "gchat", ref.domain);
  if (!inst || inst.orgId !== t.orgId) return;
  const [agent] = await ctx.db.select().from(agents).where(eq(agents.userId, t.agentId));
  if (!agent) return;
  const result = (t.result ?? {}) as { summary?: string; cancelledBy?: string };
  const at = USER_RE.test(ref.requester) ? `<${ref.requester}>` : "";
  const body = t.status === "done" ? (result.summary ? `${at} Done: ${result.summary}` : `${at} Done with "${t.title}".`)
    : t.status === "failed" ? `${at} I couldn't finish "${t.title}"${result.summary ? `: ${result.summary}` : "."} My owner has been told.`
      : `${at} "${t.title}" was cancelled${result.cancelledBy ? ` (${result.cancelledBy})` : ""}.`;
  await api(ctx).createMessage(ref.space, say(teammateLine(agent, body.trim())), { thread: ref.thread });
}

// ---- card clicks
export async function handleCardClick(ctx: Ctx, e: ChatEvent): Promise<Json> {
  const inst = await installOf(ctx, e);
  if (!inst) return say(NOT_CONNECTED);
  const who = await mapSender(ctx, inst, e);
  const verb = e.action?.actionMethodName ?? e.common?.invokedFunction ?? "";
  const value = (e.action?.parameters ?? []).find((p) => p.key === "value")?.value ?? e.common?.parameters?.value ?? "";
  const out = await chatAction(ctx, {
    platform: "gchat", orgId: inst.orgId, orgName: inst.orgName, killed: inst.killed, userId: who.userId, verb, value: String(value).slice(0, 200),
    actor: `gchat:${inst.externalId}:${e.user?.name ?? "unknown"}`,
  });
  if (out.kind === "approval") return { actionResponse: { type: "UPDATE_MESSAGE" }, ...approvalCard(out.approval, out.who, out.url, out.text) };
  if (out.kind === "access_requested" && out.notice) await sendToPerson(ctx, inst, out.notice.ownerId, accessRequestCard(out.notice)).catch(() => undefined);
  if (kindOf(e) === "dm" || !e.space?.name || !e.user?.name) return { actionResponse: { type: "NEW_MESSAGE" }, text: out.text };
  // In a space the reply is only for the person who clicked.
  await api(ctx).createMessage(e.space.name, say(out.text), { thread: e.message?.thread?.name ?? null, privateTo: e.user.name }).catch(() => undefined);
  return {};
}

/** REMOVED_FROM_SPACE in a DM: forget that DM space. */
export async function forgetDm(ctx: Ctx, e: ChatEvent) {
  const inst = await installOf(ctx, e);
  if (!inst || !e.user?.name || kindOf(e) !== "dm") return;
  await ctx.db.update(chatUsers).set({ dmRef: null }).where(and(eq(chatUsers.platform, "gchat"), eq(chatUsers.orgId, inst.orgId), eq(chatUsers.chatUserId, e.user.name)));
}

