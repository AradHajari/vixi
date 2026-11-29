// "Ask the company" from Slack (CONTRACT §1.2 rules, §2 knowledge answer). The audience decides what may be used:
// - DM or a private `/vixi ask` reply: the asker alone (channel slack_dm; restricted hints allowed).
// - Public channel (not shared with another company): only org-wide content (channel slack_public).
// - Private channel / group DM: every human member must be a mapped, active org person and ALL of them must hold both
//   keys (channel slack_private, audience = members). Anyone unmatched (Slack Connect, guests outside Vixi AI) → refuse.
// Restricted hints are only shown to the asker: inline in a DM, ephemeral in a channel.
import type { AnswerChannel, AnswerResult, RestrictedHint } from "@hermes/protocol";
import { randomBytes } from "node:crypto";
import type { Ctx } from "../../context";
import { HttpError } from "../../lib/errors";
import { type Principal, requirePrincipal, resolvePrincipal } from "../../services/knowledge/acl";
import { answer, restrictedHints } from "../../services/knowledge/answer";
import { kdeps } from "../../services/knowledge/deps";
import { answerBlocks, esc, hintBlocks, UNMAPPED_TEXT } from "./blocks";
import { guard, type Install, mapSlackUser } from "./store";
import { redisKey } from "../../lib/redis";

export const ANSWER_TTL_S = 7 * 86400;
export const RECENT_MAX = 10;

export interface StoredAnswer {
  orgId: string; teamId: string; askerId: string; question: string; answer_md: string; channel: AnswerChannel;
  citations: Array<{ n: number; documentId: string; chunkId: number }>; verifiedAnswerId: string | null; gapId: string | null; at: string;
}

export type Audience = { channel: AnswerChannel; principals: Principal[] } | { refuse: string };

/** Who will see a reply in this Slack conversation, as knowledge principals (asker first). */
export async function audienceFor(ctx: Ctx, inst: Install, asker: Principal, conversation: string, o: { privateReply?: boolean } = {}): Promise<Audience> {
  if (o.privateReply || conversation.startsWith("D")) return { channel: "slack_dm", principals: [asker] };
  const info = await guard(ctx, inst, () => inst.api.channelInfo(conversation));
  if (info.is_im) return { channel: "slack_dm", principals: [asker] };
  const shared = !!(info.is_ext_shared || info.is_shared);
  if (!info.is_private && !info.is_mpim && !shared) return { channel: "slack_public", principals: [asker] };
  // Private channel, group DM, or a channel shared with another company: everyone in it must hold both keys.
  const members = await guard(ctx, inst, () => inst.api.members(conversation));
  const principals: Principal[] = [asker];
  for (const m of members) {
    if (m === inst.botUserId) continue;
    const mapped = await mapSlackUser(ctx, inst, m);
    if (mapped.isBot) continue;
    if (!mapped.userId) return { refuse: "Some people in this conversation aren't in your Vixi AI organization, so I can't share company knowledge here. Ask me in a DM." };
    if (principals.some((p) => p.userId === mapped.userId)) continue;
    const p = await resolvePrincipal(ctx.db, mapped.userId, inst.orgId);
    if (!p) return { refuse: "Some people in this conversation aren't active in your Vixi AI organization, so I can't share company knowledge here. Ask me in a DM." };
    principals.push(p);
  }
  return { channel: "slack_private", principals };
}

/** The asker as a knowledge principal, or a user-facing reason why not. */
export async function askerPrincipal(ctx: Ctx, inst: Install, slackUserId: string): Promise<Principal | string> {
  const m = await mapSlackUser(ctx, inst, slackUserId);
  if (!m.userId) return UNMAPPED_TEXT(inst.orgName);
  try { return await requirePrincipal(ctx.db, m.userId, inst.orgId); } catch (err) {
    if (err instanceof HttpError) return "Your Vixi AI role can't use company knowledge.";
    throw err;
  }
}

export interface AskResult { text: string; blocks: unknown[]; ephemeralHints: RestrictedHint[]; result: AnswerResult | null }

/** Runs the answer for a Slack audience and builds the reply (stores the context for feedback / save buttons). */
export async function askInSlack(ctx: Ctx, inst: Install, o: { slackUserId: string; conversation: string; question: string; privateReply?: boolean }): Promise<AskResult> {
  const say = (text: string): AskResult => ({ text, blocks: [{ type: "section", text: { type: "mrkdwn", text: esc(text) } }], ephemeralHints: [], result: null });
  if (inst.killed) return say("Vixi AI is paused for your organization right now.");
  const question = o.question.replace(/<@[A-Z0-9]+>/g, "").trim();
  if (!question) return say("Ask me a question about your company, like \"What's our travel policy?\"");
  const asker = await askerPrincipal(ctx, inst, o.slackUserId);
  if (typeof asker === "string") return say(asker);
  const aud = await audienceFor(ctx, inst, asker, o.conversation, { privateReply: o.privateReply });
  if ("refuse" in aud) return say(aud.refuse);
  let r: AnswerResult;
  try {
    r = await answer(ctx, { principals: aud.principals, question, channel: aud.channel, actor: `slack:${inst.teamId}:${o.slackUserId}`, orgName: inst.orgName });
  } catch (err) {
    if (err instanceof HttpError && err.status === 501) return say("Answers aren't set up for your organization yet.");
    throw err;
  }
  // Hints for the asker only: the answer's own (DM) or computed for the asker alone and shown ephemerally (channels).
  let ephemeralHints: RestrictedHint[] = [];
  if (aud.channel !== "slack_dm" && !asker.guest) {
    const [qv] = await kdeps(ctx).embedder.embed([question], "query");
    ephemeralHints = await restrictedHints(ctx, asker, question, qv!, r.citations.map((c) => c.documentId));
  }
  const key = randomBytes(9).toString("base64url");
  const stored: StoredAnswer = {
    orgId: inst.orgId, teamId: inst.teamId, askerId: asker.userId, question, answer_md: r.answer_md, channel: aud.channel,
    citations: r.citations.map((c) => ({ n: c.n, documentId: c.documentId, chunkId: c.chunkId })),
    verifiedAnswerId: r.verifiedAnswerId ?? null, gapId: r.gapId ?? null, at: new Date(ctx.clock.now()).toISOString(),
  };
  await ctx.redis.set(redisKey("slack", "ans", key), JSON.stringify(stored), "EX", ANSWER_TTL_S);
  const recent = redisKey("slack", "recent", asker.userId);
  await ctx.redis.multi().lpush(recent, JSON.stringify({ q: question.slice(0, 200), confidence: r.confidence, sources: r.citations.length, at: stored.at }))
    .ltrim(recent, 0, RECENT_MAX - 1).expire(recent, 30 * 86400).exec();
  const blocks = answerBlocks(r, { answerKey: key, hints: aud.channel === "slack_dm" ? r.restrictedHints : [], canSave: r.citations.length > 0 && !r.verifiedAnswerId });
  return { text: r.answer_md.slice(0, 3000), blocks, ephemeralHints, result: r };
}

export async function loadAnswer(ctx: Ctx, key: string): Promise<StoredAnswer | null> {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(key)) return null;
  const raw = await ctx.redis.get(redisKey("slack", "ans", key));
  return raw ? (JSON.parse(raw) as StoredAnswer) : null;
}

/** Posts the hints ephemerally to the asker in a channel. */
export async function postEphemeralHints(ctx: Ctx, inst: Install, o: { channel: string; user: string; threadTs?: string | null; hints: RestrictedHint[] }) {
  if (!o.hints.length) return;
  await guard(ctx, inst, () => inst.api.postEphemeral({
    channel: o.channel, user: o.user, thread_ts: o.threadTs ?? undefined, text: "Someone owns a document that may help.", blocks: hintBlocks(o.hints),
  }));
}
