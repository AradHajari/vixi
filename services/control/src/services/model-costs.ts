// Model cost table (USD per 1M tokens) for the admin cost/margin view. We compute cost ourselves from exact token
// counts instead of trusting LiteLLM's `spend`, because a provider can have a long-prompt tier (> N prompt tokens, `longPrompt`)
// that LiteLLM's flat price misses. Never shown to users (they see tokens/requests only). Update with the provider's list.
import type { SpendLogRow } from "./litellm";

interface Rate { input: number; output: number; cacheWrite: number; cacheRead: number }
/** `base` applies until the first `from` date; each `changes` entry (ascending, UTC instants) replaces it from then on. */
interface ModelPrice { base: Rate; changes?: { from: string; rate: Rate }[]; longPrompt?: { over: number; rate: Rate } }

// REAL LIST PRICES (owner, 2026-11-23). Cache-creation (cacheWrite) is NOT published: set equal to the input price (marked
// below). Batch/flex (50%) is not used; hydrogen's free tier is ignored (bill list). The carbon price rises on 2026-12-01
// (UTC): costUsd() picks the rate by the request's own time, so no deploy is needed on the day (test: model-costs.test.ts).
// services/model-proxy/config.yaml (LiteLLM, flat price, only a fallback when a model is unknown here) carries the current rate.
export const MODEL_PRICES_USD_PER_MTOK: Record<string, ModelPrice> = {
  // Anthropic list prices (read 2026-12-02; cacheWrite = 5-minute cache write, published). Haiku 5.5: prompts over 100K cost more.
  "claude-sonnet-5-5": { base: { input: 2.0, output: 10.0, cacheWrite: 2.5, cacheRead: 0.1 } },
  "claude-haiku-5-5": { base: { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 }, longPrompt: { over: 100_000, rate: { input: 0.5, output: 2.5, cacheWrite: 0.625, cacheRead: 0.05 } } },
  "gemini-4-neon": { base: { input: 3.0, output: 15.0, cacheWrite: 3.0 /* = input, unpublished */, cacheRead: 0.15 } },
  "gemini-4-carbon": {
    base: { input: 2.0, output: 10.0, cacheWrite: 2.0 /* = input, unpublished */, cacheRead: 0.1 },
    changes: [{ from: "2026-12-01T00:00:00Z", rate: { input: 4.0, output: 20.0, cacheWrite: 4.0 /* = input, unpublished */, cacheRead: 0.2 } }],
  },
  // gemini-3.8-flash / 3.6-flash (Google price list read 2026-11-23): introductory 0.75 / 3.75 / 0.075 through 2026-12-31, 1.5 / 7.5 / 0.15 from 2027-01-01.
  "gemini-3.8-flash": {
    base: { input: 0.75, output: 3.75, cacheWrite: 0.75 /* = input, unpublished */, cacheRead: 0.075 },
    changes: [{ from: "2027-01-01T00:00:00Z", rate: { input: 1.5, output: 7.5, cacheWrite: 1.5 /* = input, unpublished */, cacheRead: 0.15 } }],
  },
  "gemini-3.6-flash": {
    base: { input: 0.75, output: 3.75, cacheWrite: 0.75 /* = input, unpublished */, cacheRead: 0.075 },
    changes: [{ from: "2027-01-01T00:00:00Z", rate: { input: 1.5, output: 7.5, cacheWrite: 1.5 /* = input, unpublished */, cacheRead: 0.15 } }],
  },
  // ESTIMATES (not on Google's price page when read): 3.7 and 3.5 flash priced like 3.8 / 3.6 flash. Bake-off use only.
  "gemini-3.7-flash": { base: { input: 0.75, output: 3.75, cacheWrite: 0.75, cacheRead: 0.075 } },
  "gemini-3.5-flash": { base: { input: 0.75, output: 3.75, cacheWrite: 0.75, cacheRead: 0.075 } },
  "gemini-3.1-pro-preview": { base: { input: 2.0, output: 12.0, cacheWrite: 2.0, cacheRead: 0.2 }, longPrompt: { over: 200_000, rate: { input: 4.0, output: 18.0, cacheWrite: 4.0, cacheRead: 0.4 } } },
  "gemini-4-hydrogen": { base: { input: 1.5, output: 7.5, cacheWrite: 1.5 /* = input, unpublished */, cacheRead: 0.075 } },
};

export interface TokenUsage { promptTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** Exact token counts of one spend-log row. prompt_tokens includes cache reads and writes. */
export function usageOf(r: SpendLogRow): TokenUsage {
  const u = (r.metadata?.usage_object ?? {}) as Record<string, unknown>;
  const details = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
  return {
    promptTokens: n(r.prompt_tokens ?? u.prompt_tokens),
    outputTokens: n(r.completion_tokens ?? u.completion_tokens),
    cacheReadTokens: n(u.cache_read_input_tokens ?? details.cached_tokens),
    cacheWriteTokens: n(u.cache_creation_input_tokens ?? details.cache_creation_tokens),
  };
}

/** Uncached input = prompt − cache reads − cache writes (never negative). */
export function uncachedInput(u: TokenUsage): number {
  return Math.max(0, u.promptTokens - u.cacheReadTokens - u.cacheWriteTokens);
}

/** Normalizes "gemini/gemini-4-hydrogen" / "gemini-4-hydrogen-20261001" to a table key. */
export function priceKey(model: string | null | undefined): string | null {
  if (!model) return null;
  for (const k of Object.keys(MODEL_PRICES_USD_PER_MTOK)) if (model.includes(k)) return k;
  return null;
}

/** USD cost of one request; null when the model is unknown (reported separately, never silently zero). */
export function costUsd(model: string | null | undefined, u: TokenUsage, at: Date | string | number = Date.now()): number | null {
  const key = priceKey(model);
  if (!key) return null;
  const p = MODEL_PRICES_USD_PER_MTOK[key]!;
  const t = new Date(at).getTime();
  let base = p.base;
  if (Number.isFinite(t)) for (const c of p.changes ?? []) if (t >= Date.parse(c.from)) base = c.rate;
  const rate = p.longPrompt && u.promptTokens > p.longPrompt.over ? p.longPrompt.rate : base;
  return (uncachedInput(u) * rate.input + u.outputTokens * rate.output + u.cacheWriteTokens * rate.cacheWrite + u.cacheReadTokens * rate.cacheRead) / 1_000_000;
}
