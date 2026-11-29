// "Ask the company" from Teams / Google Chat with the platform's audience (CONTRACT §1.2, §7):
// - 1:1 / DM: the asker alone (`*_dm`; restricted hints inline).
// - Group chat: every human member must map to an active org person and all of them hold both keys (`*_private`);
//   anyone unmapped → refusal.
// - Teams channel / Chat space: the whole team's (space's) members. All mapped → `*_private` with all of them; some
//   unmapped but none external (guest / other tenant / other Workspace) → org-wide content only (`*_public`); anyone
//   external → refusal.
// Restricted hints only ever reach the asker (inline in a DM, privately otherwise: a 1:1 card in Teams, a private
// message in Chat).
import type { AnswerChannel, AnswerResult, RestrictedHint } from "@hermes/protocol";
import { randomBytes } from "node:crypto";
import type { Ctx } from "../../context";
import { HttpError } from "../../lib/errors";
import { type Principal, requirePrincipal, resolvePrincipal } from "../../services/knowledge/acl";
import { answer, restrictedHints } from "../../services/knowledge/answer";
import { kdeps } from "../../services/knowledge/deps";
import { type ChatPlatform, type MappedChatUser, PLATFORM_LABEL } from "./store";
import { redisKey } from "../../lib/redis";

export const ANSWER_TTL_S = 7 * 86400;
export type ConversationKind = "dm" | "group" | "channel";
export type ChatAudience = { channel: AnswerChannel; principals: Principal[] } | { refuse: string };

export interface StoredChatAnswer {
  platform: ChatPlatform; orgId: string; askerId: string; question: string; answer_md: string; channel: AnswerChannel;
  citations: Array<{ n: number; documentId: string; chunkId: number }>; verifiedAnswerId: string | null; gapId: string | null; at: string;
}

export const unmappedText = (platform: ChatPlatform, org: string) =>
  `I couldn't match your ${PLATFORM_LABEL[platform]} account to a Vixi AI account in ${org}. Ask an admin to invite your work email.`;
export const PAUSED_TEXT = "Vixi AI is paused for your organization right now.";

/** The asker as a knowledge principal, or a user-facing reason why not. */
export async function askerPrincipal(ctx: Ctx, platform: ChatPlatform, orgId: string, orgName: string, userId: string | null): Promise<Principal | string> {
  if (!userId) return unmappedText(platform, orgName);
  try { return await requirePrincipal(ctx.db, userId, orgId); } catch (err) {
    if (err instanceof HttpError) return "Your Vixi AI role can't use company knowledge.";
    throw err;
  }
}

/** The audience of a reply in this conversation, from its (already mapped) human members. */
export async function audienceOf(ctx: Ctx, platform: ChatPlatform, orgId: string, asker: Principal, kind: ConversationKind, members: MappedChatUser[]): Promise<ChatAudience> {
  if (kind === "dm") return { channel: `${platform}_dm`, principals: [asker] };
  const humans = members.filter((m) => !m.isBot);
  const refuse = { refuse: `Some people in this conversation aren't in your Vixi AI organization, so I can't share company knowledge here. Message me 1:1 instead.` };
  if (humans.some((m) => m.external)) return refuse;
  const principals: Principal[] = [asker];
  let unmapped = false;
  for (const m of humans) {
    if (!m.userId) { unmapped = true; continue; }
    if (principals.some((p) => p.userId === m.userId)) continue;
    const p = await resolvePrincipal(ctx.db, m.userId, orgId);
    if (!p) { unmapped = true; continue; }
    principals.push(p);
  }
  if (!unmapped) return { channel: `${platform}_private`, principals };
  // Same tenant / Workspace, but not everyone can be checked: org-wide content only in a channel, refuse in a group chat.
  return kind === "channel" ? { channel: `${platform}_public`, principals: [asker] } : refuse;
}

export interface ChatAnswer { result: AnswerResult; key: string; inlineHints: RestrictedHint[]; askerHints: RestrictedHint[]; canSave: boolean }

/** Runs the answer for the audience, keeps its context for feedback / save (7 days), and splits the hints. */
export async function chatAnswer(ctx: Ctx, o: { platform: ChatPlatform; orgId: string; orgName: string; asker: Principal; audience: { channel: AnswerChannel; principals: Principal[] }; question: string; actor: string }): Promise<ChatAnswer | string> {
  let r: AnswerResult;
  try {
    r = await answer(ctx, { principals: o.audience.principals, question: o.question, channel: o.audience.channel, actor: o.actor, orgName: o.orgName });
  } catch (err) {
    if (err instanceof HttpError && err.status === 501) return "Answers aren't set up for your organization yet.";
    throw err;
  }
  const dm = o.audience.channel.endsWith("_dm");
  let askerHints: RestrictedHint[] = [];
  if (!dm && !o.asker.guest) {
    const [qv] = await kdeps(ctx).embedder.embed([o.question], "query");
    askerHints = await restrictedHints(ctx, o.asker, o.question, qv!, r.citations.map((c) => c.documentId));
  }
  const key = randomBytes(9).toString("base64url");
  const stored: StoredChatAnswer = {
    platform: o.platform, orgId: o.orgId, askerId: o.asker.userId, question: o.question, answer_md: r.answer_md, channel: o.audience.channel,
    citations: r.citations.map((c) => ({ n: c.n, documentId: c.documentId, chunkId: c.chunkId })),
    verifiedAnswerId: r.verifiedAnswerId ?? null, gapId: r.gapId ?? null, at: new Date(ctx.clock.now()).toISOString(),
  };
  await ctx.redis.set(redisKey("chat", "ans", key), JSON.stringify(stored), "EX", ANSWER_TTL_S);
  return { result: r, key, inlineHints: dm ? r.restrictedHints : [], askerHints, canSave: r.citations.length > 0 && !r.verifiedAnswerId };
}

export async function loadChatAnswer(ctx: Ctx, key: string): Promise<StoredChatAnswer | null> {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(key)) return null;
  const raw = await ctx.redis.get(redisKey("chat", "ans", key));
  return raw ? (JSON.parse(raw) as StoredChatAnswer) : null;
}

/** Removes mentions and markup from an incoming message. */
export function cleanText(s: string): string {
  return s.replace(/<at>[^<]*<\/at>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/^\s*@\S+\s*/, " ").replace(/\s+/g, " ").trim();
}
