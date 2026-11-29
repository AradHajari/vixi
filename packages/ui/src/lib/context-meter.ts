// The context ring's pure logic (components/app/chat/context-ring.tsx): levels, percentages, labels, merging the exact
// figure the provider reported with what is only an estimate (an attached image, text typed but not sent), compactions.
// The numbers come from the instance (context_meter.py, `ContextMeter`); nothing here invents one.
import type { ContextMeter } from "@hermes/protocol";

export type ContextLevel = "ok" | "warn" | "high" | "full";
export const CHARS_PER_TOKEN = 3.6;

/** What is in the composer and not sent yet: images are priced like the instance learned, text by its length. */
export interface Draft { images: number; chars: number }
export const NO_DRAFT: Draft = { images: 0, chars: 0 };

/** The figure to show: the meter's own, plus the draft; `estimate` when any part of it is not the provider's count. */
export function currentUsed(m: ContextMeter | null, draft: Draft = NO_DRAFT): { tokens: number; estimate: boolean } {
  const base = m?.used_tokens ?? 0;
  const extra = draft.images * (m?.image_tokens_each ?? 1500) + Math.round(draft.chars / CHARS_PER_TOKEN);
  return { tokens: base + extra, estimate: !m || m.used_tokens === null || m.source !== "exact" || extra > 0 };
}

/**
 * Is there a figure to draw? A chat that exists but whose meter is unread, failed or reports nothing ("Not measured yet") must
 * never be drawn as 0%; only a chat that does not exist yet (no history) is a true 0.
 */
export function usedKnown(m: ContextMeter | null, hasSession: boolean): boolean {
  return hasSession ? m !== null && m.used_tokens !== null : true;
}

export const percentOf = (n: number, of: number): number => (of > 0 ? Math.min(100, Math.max(0, (100 * n) / of)) : 0);

/**
 * ok below 75% of the point where Vixi summarizes earlier messages, warn from 75%, high from 90%; full when the window
 * itself is nearly gone (95%) or the chat reported itself too long. (tokenLevel's semantics, measured against the trigger.)
 */
export function contextLevel(used: number, compactAt: number, windowTokens: number, full = false): ContextLevel {
  if (full || (windowTokens > 0 && used / windowTokens >= 0.95)) return "full";
  const f = compactAt > 0 ? used / compactAt : 0;
  return f >= 0.9 ? "high" : f >= 0.75 ? "warn" : "ok";
}

/** Tokens and percent of the trigger still free before the earlier messages are summarized (0 once past it). */
export function untilCompaction(used: number, compactAt: number): { tokens: number; pct: number } {
  const tokens = Math.max(0, compactAt - used);
  return { tokens, pct: compactAt > 0 ? Math.round((100 * tokens) / compactAt) : 0 };
}

export const formatTokens = (n: number, locale?: string): string => Math.round(n).toLocaleString(locale);
/** "84k", "1.0M": the short label for a tight place. */
export function shortTokens(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n));
}
/** Percent for the hover line: one decimal under 10%, whole above, never "0%" for something used. */
export function percentLabel(p: number): string {
  if (p > 0 && p < 0.1) return "<0.1%";
  return p < 10 ? `${(Math.round(p * 10) / 10).toString()}%` : `${Math.round(p)}%`;
}

/** USD with sensible precision: "<$0.001" for tiny, three decimals under a dollar, two above; null = "Not reported". */
export function costLabel(usd: number | null | undefined, approx = false): string | null {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return null;
  const body = usd > 0 && usd < 0.001 ? "<$0.001" : usd < 1 ? "$" + usd.toFixed(3) : "$" + usd.toFixed(2);
  return approx && !body.startsWith("<") ? "~" + body : body;
}

/** Cache-hit share of a prompt (0-100), null when nothing was cached. */
export function hitPercent(cached: number, input: number): number | null {
  return input > 0 && cached > 0 ? Math.round((100 * cached) / input) : null;
}

/** The popover's two tables ("Last call", "This chat"): uncached input, cached input, output, total, cost. */
export interface UsageRows { fresh: number; cached: number; output: number; total: number; hit: number | null; cost: string | null }
export function usageRows(m: ContextMeter | null): { last: UsageRows | null; chat: UsageRows | null; helpers: (UsageRows & { sessions: number }) | null; withHelpers: string | null } {
  const l = m?.last_call, t = m?.totals, h = m?.helpers;
  const both = t && h && t.cost_usd != null && h.cost_usd != null ? t.cost_usd + h.cost_usd : null;
  return {
    helpers: h ? { sessions: h.sessions, fresh: h.fresh, cached: h.cache_read, output: h.output, total: h.total, hit: hitPercent(h.cache_read, h.input), cost: costLabel(h.cost_usd, h.cost_approx) } : null,
    withHelpers: h ? costLabel(both, !!(t?.cost_approx || h.cost_approx)) : null,
    last: l ? { fresh: l.fresh_tokens, cached: l.cache_read_tokens, output: l.output_tokens, total: l.total_tokens, hit: hitPercent(l.cache_read_tokens, l.input_tokens), cost: costLabel(l.cost_usd) } : null,
    chat: t ? { fresh: t.fresh, cached: t.cache_read, output: t.output, total: t.total, hit: hitPercent(t.cache_read, t.input), cost: costLabel(t.cost_usd, t.cost_approx) } : null,
  };
}


/** Combined USD spend for the chat (main chat + helpers), falling back to helper run spend when meter totals are unavailable. */
export function totalChatSpendUsd(m: ContextMeter | null, helperRunsUsd = 0): { usd: number; approx: boolean } | null {
  const main = m?.totals?.cost_usd;
  const helpers = m?.helpers?.cost_usd;
  if (main != null || helpers != null) {
    const h = Math.max(helpers ?? 0, helperRunsUsd);
    const total = (main ?? 0) + h;
    if (total > 0) return { usd: total, approx: !!(m?.totals?.cost_approx || m?.helpers?.cost_approx) };
  }
  return helperRunsUsd > 0 ? { usd: helperRunsUsd, approx: false } : null;
}

/** Share of the last call's prompt the provider served from its cache (0-100), or null when it reported none. */
export function cachedShare(m: ContextMeter | null): number | null {
  const c = m?.last_call;
  return c && c.input_tokens > 0 && c.cache_read_tokens > 0 ? Math.round((100 * c.cache_read_tokens) / c.input_tokens) : null;
}

/** What the last compaction freed: before -> after, both known, else null. */
export function compactionFreed(m: ContextMeter | null): { before: number; after: number; freed: number } | null {
  const l = m?.compactions.last;
  return l && l.before !== null && l.after !== null && l.before >= l.after ? { before: l.before, after: l.after, freed: l.before - l.after } : null;
}

/** A pushed or fetched payload that is a meter (shape-checked; the stream may carry anything). */
export function asMeter(raw: unknown): ContextMeter | null {
  const o = raw as Partial<ContextMeter> | null;
  if (!o || typeof o !== "object" || o.v !== 2 || typeof o.window_tokens !== "number" || typeof o.compact_at_tokens !== "number") return null;
  if (o.used_tokens !== null && typeof o.used_tokens !== "number") return null;
  if (!o.compactions || typeof o.compactions !== "object") return null;
  return o as ContextMeter;
}

/**
 * The newer of two meters of one chat. A push and a fetch can cross: the older one never replaces the newer; another chat's
 * meter never replaces this one.
 */
export function mergeMeter(prev: ContextMeter | null, next: ContextMeter | null, sessionId: string | null): ContextMeter | null {
  if (!next || (sessionId && next.session_id && next.session_id !== sessionId)) return prev;
  if (!prev || prev.session_id !== next.session_id) return next;
  const a = prev.updated_at ?? 0, b = next.updated_at ?? 0;
  return b >= a ? next : prev;
}

/** The ring's empty state: a chat that has not run yet (0 / window), the window of the model it will use. */
export function emptyMeter(sessionId: string, windowTokens = 1_048_576, compactAt = 250_000): ContextMeter {
  return {
    v: 2, session_id: sessionId, source: "none", stale: null, updated_at: null, used_tokens: null, window_tokens: windowTokens,
    compact_at_tokens: compactAt, percent: null, percent_to_compaction: null, images: 0, image_tokens_each: 1500, model: null, last_call: null,
    breakdown: null, breakdown_source: "estimate", totals: null, compactions: { count: 0, last: null }, cache_ttl_s: 300, cache_warm: false,
  };
}
