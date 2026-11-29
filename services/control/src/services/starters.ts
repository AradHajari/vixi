// Empty-chat starters (docs/qa/2026-10-29/fixes/onboarding-starters.md). GET /v1/starters answers at once from the
// shared catalog (packages/protocol starters.ts) with the user's real connections, onboarding interests, edu role and
// recent chat titles; a Haiku call refreshes it in the background (stale-while-revalidate, cached in Redis) and never
// blocks the screen. Every failure degrades to the catalog.
import {
  isConnected, parseModelStarters, pickStarters, STARTER_ICONS, type Connection, type EduProfileRole, type Interest,
  type PickInput, type Starter, type StartersReply,
} from "@hermes/protocol";
import { and, desc, eq } from "drizzle-orm";
import type { Ctx } from "../context";
import { chatSessions } from "../db/schema";
import { notInternalSession } from "./sessions";
import { sha256 } from "../lib/crypto";
import { listConnections } from "./connections";
import { getProfile } from "./edu/profile";
import type { ChatMessage, ChatModel } from "./edu/llm";
import { getSettings } from "./settings";
import { redisKey } from "../lib/redis";

export const STARTERS_TTL_S = 86_400;
export const STARTERS_LOCK_S = 600;
const UNTITLED = new Set(["new chat", "untitled", ""]);

export interface StarterInputs { connections: Connection[] | null; interests: Interest[]; role: EduProfileRole | null; recent: string[] }
export interface Cached { model: Starter[]; inputsHash: string; at: number }

/** A BCP 47 tag we accept (anything else is "en"). */
export const cleanLocale = (l: unknown): string => (typeof l === "string" && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(l) ? l : "en");
/** An IANA time zone this runtime knows (anything else is UTC). */
export function cleanTz(tz: unknown): string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return tz; } catch { return "UTC"; }
}
/** Today in `tz` as YYYY-MM-DD, and its day number (the picker's daily `seed`). */
export function today(nowMs: number, tz: string): { date: string; day: number } {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(nowMs);
  return { date, day: Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000) };
}
export const languageName = (locale: string): string => {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(locale) ?? "English"; } catch { return "English"; }
};

const connectedIds = (i: StarterInputs) => (i.connections ?? []).filter(isConnected).map((c) => c.id).sort();

/** Changes whenever what the model saw changes: connected apps, interests, role, recent chats, or the day. */
export function starterInputsHash(i: StarterInputs, day: number): string {
  return sha256(JSON.stringify([connectedIds(i), [...i.interests].sort(), i.role, i.recent, day])).slice(0, 32);
}

/** Why the background refresh is skipped (null = refresh). Cheap checks only; the lock comes after. */
export function skipRefresh(o: { model: string; inputs: StarterInputs; cached: Cached | null; hash: string; nowMs: number }): string | null {
  if (!o.model) return "disabled";
  if (o.inputs.role === "student" || o.inputs.role === "teacher") return "edu_role";
  if (!o.inputs.interests.length && !connectedIds(o.inputs).length && !o.inputs.recent.length) return "nothing_to_personalise";
  if (o.cached && o.cached.inputsHash === o.hash && o.nowMs - o.cached.at < STARTERS_TTL_S * 1000) return "fresh";
  return null;
}

export const STARTER_SYSTEM = (connected: Pick<Connection, "id" | "unlocks">[], language: string) => `You write up to 3 conversation starters for the empty chat of Vixi AI, a personal assistant. One tap sends the prompt, so each prompt is a complete request Vixi can start on with no questions. Vixi can always: research and compare on the web in a real browser, write and edit, plan, explain, make files the user can download (documents, spreadsheets, slides), and read a file the user attaches.
Apps connected right now (only these): ${connected.length ? connected.map((c) => `${c.id}: ${c.unlocks.join(", ")}`).join("; ") : "none"}.
Never suggest anything needing an app not listed, any payment or purchase, sending a message without a draft first, or anything about the user's private data that is not in a listed app.
Reply with JSON only: {"starters":[{"title","prompt","icon","uses"}]}. title: 2-4 words, at most 28 characters, sentence case. prompt: first person, imperative, 30-180 characters, one sentence, specific (a real place, product type or topic). icon: one of ${STARTER_ICONS.join(", ")}. uses: the connected app id it needs, or null.
Make them different in kind. Fit the interests, today's date and season, and do not repeat recent chats. Write title and prompt in ${language}.`;

/** The model call's messages: the system prompt lists only connected apps; the user turn is JSON. */
export function starterMessages(i: StarterInputs, o: { locale: string; date: string; seed: number }): ChatMessage[] {
  const connected = (i.connections ?? []).filter(isConnected);
  return [
    { role: "system", content: STARTER_SYSTEM(connected, languageName(o.locale)) },
    { role: "user", content: JSON.stringify({ today: o.date, interests: i.interests, connected: connected.map((c) => c.id), recentChats: i.recent, seed: o.seed }) },
  ];
}

/** Everything the picker needs, fetched in parallel; each part fails soft. */
export async function starterInputs(ctx: Ctx, userId: string): Promise<StarterInputs> {
  const soft = <T>(p: Promise<T>, fallback: T, what: string) => p.catch((e: unknown) => { ctx.log.info({ userId, what, err: String(e) }, "starters input unavailable"); return fallback; });
  const [connections, interests, role, recent] = await Promise.all([
    soft<Connection[] | null>(listConnections(ctx, userId), null, "connections"),
    soft(getSettings(ctx.db, userId).then((s) => s.onboarding.interests), [] as Interest[], "settings"),
    soft(getProfile(ctx, userId).then((p) => p.role), null as EduProfileRole | null, "profile"),
    soft(ctx.db.select({ title: chatSessions.title }).from(chatSessions).where(and(eq(chatSessions.userId, userId), notInternalSession))
      .orderBy(desc(chatSessions.lastActive)).limit(8)
      .then((rows) => rows.map((r) => (r.title ?? "").trim().slice(0, 60)).filter((t) => !UNTITLED.has(t.toLowerCase()))), [] as string[], "sessions"),
  ]);
  return { connections, interests, role, recent };
}

const cacheKey = (userId: string, locale: string) => redisKey("starters", "v1", userId, locale);

async function readCache(ctx: Pick<Ctx, "redis">, key: string): Promise<Cached | null> {
  const raw = await ctx.redis.get(key).catch(() => null);
  if (!raw) return null;
  try { const c = JSON.parse(raw) as Cached; return Array.isArray(c.model) && typeof c.inputsHash === "string" ? c : null; } catch { return null; }
}

/** Asks the model, validates, and caches when at least two survive. Errors are logged once, without prompt text. */
export async function refreshStarters(ctx: Pick<Ctx, "redis" | "log" | "env" | "clock">, chat: ChatModel, userId: string, a: {
  inputs: StarterInputs; locale: string; date: string; seed: number; hash: string;
}): Promise<Starter[] | null> {
  try {
    const text = await chat.chat(userId, {
      // Thinking off (Haiku 5.5 spent all 600 tokens thinking: empty replies, QA-OTHER-4). Three English starters are
      // ~330 tokens; 900 leaves room for scripts that take more tokens per word.
      model: ctx.env.STARTERS_MODEL, json: true, thinking: "off", maxTokens: 900, timeoutMs: ctx.env.STARTERS_TIMEOUT_MS, feature: "starters",
      messages: starterMessages(a.inputs, a),
    });
    const model = parseModelStarters(text, connectedIds(a.inputs), a.inputs.recent);
    if (model.length < 2) { ctx.log.info({ userId, kept: model.length }, "starters model reply unusable"); return null; }
    const c: Cached = { model, inputsHash: a.hash, at: ctx.clock.now() };
    await ctx.redis.set(cacheKey(userId, a.locale), JSON.stringify(c), "EX", STARTERS_TTL_S);
    return model;
  } catch (e) {
    ctx.log.info({ userId, err: e instanceof Error ? e.message : String(e) }, "starters model refresh failed");
    return null;
  }
}

/**
 * GET /v1/starters: the catalog pick (with cached model starters when they were made for exactly these inputs today),
 * and a background refresh when there is something to personalise. `inputs` is injectable for tests.
 */
export async function getStarters(ctx: Ctx, userId: string, q: { locale?: unknown; tz?: unknown }, inputs?: StarterInputs): Promise<StartersReply> {
  const locale = cleanLocale(q.locale), tz = cleanTz(q.tz);
  const nowMs = ctx.clock.now();
  const { date, day } = today(nowMs, tz);
  const i = inputs ?? (await starterInputs(ctx, userId));
  const hash = starterInputsHash(i, day);
  const cached = await readCache(ctx, cacheKey(userId, locale));
  const model = cached && cached.inputsHash === hash ? cached.model : undefined;
  const pick: PickInput = { ...i, seed: day };
  const starters = pickStarters(pick, model);
  const source = starters.some((s) => s.key.startsWith("m:")) ? "model" : "catalog";
  let refreshing = false;
  if (!skipRefresh({ model: ctx.env.STARTERS_MODEL, inputs: i, cached, hash, nowMs })) {
    // Single flight: at most one model call per user per 10 minutes.
    const lock = await ctx.redis.set(redisKey("starters", "lock", userId), "1", "EX", STARTERS_LOCK_S, "NX").catch(() => null);
    if (lock) {
      refreshing = true;
      void refreshStarters(ctx, ctx.edu.chat, userId, { inputs: i, locale, date, seed: day, hash });
    }
  }
  return { starters, source, refreshing };
}
