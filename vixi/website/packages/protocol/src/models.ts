// Named model options ("tiers") a person can pick for one chat, and the model can pick for one helper (docs/SWARM.md §4).
// Users only ever see the tier names (copy in the app dictionaries); the model ids stay on the server side (control sends
// the map to the instance, the instance writes it into its config). A chat with no pick follows the plan's default, like
// upstream Hermes' `/model reset`.
import type { PlanDef } from "./billing.ts";

/** Best first. `smart` = the plan's strongest everyday model, `fast` = the quick, light one. */
export const MODEL_TIERS = ["smart", "fast"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
/** A chat's pick; null = follow the plan's default (reset). */
export type SessionModelTier = ModelTier | null;

/** How hard a model thinks before it answers. `gemini-4-neon` cannot switch thinking off (MINIMAL is refused: measured 2026-11-25),
 *  so the lowest level is `low`. */
export type ThinkingLevel = "low" | "medium" | "high";
/** Neon at a fixed thinking level: model-proxy aliases (services/model-proxy/config.yaml) that pin Gemini's thinkingLevel whatever the
 *  client asks for. Same model and the same price as gemini-4-neon; thinking tokens are billed as output. */
export const NEON_LOW = "gemini-4-neon-low";
export const NEON_MEDIUM = "gemini-4-neon-medium";
export const NEON_HIGH = "gemini-4-neon-high";
/** The thinking level a model id fixes (the level aliases only; every other model follows the request / the chat's Thinking switch). */
export const MODEL_THINKING_LEVEL: Readonly<Record<string, ThinkingLevel>> = { [NEON_LOW]: "low", [NEON_MEDIUM]: "medium", [NEON_HIGH]: "high" };

/** The models that can sit behind each tier, strongest first (served by services/model-proxy): a plan's tier is the first
 *  one its models allow. Pro (the top plan): Best = neon thinking high, Fast = neon thinking low, Default (no pick) = the plan's
 *  default model, neon thinking medium (owner 2026-11-27: Default = medium, Fast = low, Best = highest). The other plans have no
 *  Best and Fast = gemini-3.8-flash. Server side only: never shown to people. */
export const MODEL_TIER_CANDIDATES: Readonly<Record<ModelTier, readonly string[]>> = {
  // Claude first (owner 2026-12-02, control plan.ts aiGate): only the owner's grant carries Sonnet 5.5 (Best and Default) and
  // Haiku 5.5 (Fast); test accounts carry Haiku 5.5. Every other grant has neither, so their tiers are unchanged.
  smart: ["claude-sonnet-5-5", NEON_HIGH],
  fast: ["claude-haiku-5-5", NEON_LOW, "gemini-3.8-flash"],
};
/** The thinking effort each pick runs at, for every model and plan (the instance sets it per turn: agent.thinking_body).
 *  `default` = no pick (the plan's default model). The neon level aliases pin the same level at the proxy. */
export const TIER_THINKING: Readonly<Record<ModelTier | "default", ThinkingLevel>> = { smart: "high", fast: "low", default: "medium" };
/** The everyday model behind each tier when no plan narrows it (the last candidate). */
export const MODEL_TIER_MODELS: Readonly<Record<ModelTier, string>> = {
  smart: NEON_HIGH,
  fast: "gemini-3.8-flash",
};

/** Background work (helpers\' titles, side tasks, memory and skill review) on the top plan stays on the cheapest neon level: the
 *  Fast tier's model (now neon low itself; an older tier map's neon medium is lowered to `low`). Any other model is returned as is. Mirrored in python (model_config.background_model). */
export const backgroundModel = (fastModel: string): string => (fastModel === NEON_MEDIUM ? NEON_LOW : fastModel);

export const isModelTier = (v: unknown): v is ModelTier => typeof v === "string" && (MODEL_TIERS as readonly string[]).includes(v);

/** The tiers a plan's models allow, tier -> model, best first (Free: only `fast`). This is the plan gate: the instance offers
 *  nothing else, and the plan's model key refuses any other model anyway. */
export function planModelTiers(models: PlanDef["models"]): Partial<Record<ModelTier, string>> {
  const out: Partial<Record<ModelTier, string>> = {};
  for (const t of MODEL_TIERS) {
    const m = MODEL_TIER_CANDIDATES[t].find((c) => models.allowed.includes(c));
    if (m) out[t] = m;
  }
  return out;
}

/** `tier=model,...` for the instance env at boot (`HERMES_MODEL_TIERS`, config_init.py). */
export function modelTiersEnv(tiers: Partial<Record<string, string>>): string {
  const names = [...MODEL_TIERS as readonly string[], ...Object.keys(tiers).filter((t) => !(MODEL_TIERS as readonly string[]).includes(t))];
  return names.filter((t) => tiers[t]).map((t) => `${t}=${tiers[t]}`).join(",");
}

/** This chat's model choice as the instance serves it (`GET /hermes-cloud/sessions/<id>/model`). */
export interface ModelChoiceState {
  /** Every tier, best first; `available: false` = not on this plan (shown locked with an upgrade hint). */
  tiers: Array<{ id: ModelTier; available: boolean }>;
  /** The tier the plan's default model is (null when it is none of them). Since 2026-11-27 always null: Default is its own option
   *  (medium thinking), never the same as Fast (low) or Best (high). */
  default: ModelTier | null;
  /** This chat's own pick; null = follows the default. */
  choice: SessionModelTier;
  /** What the next message runs on. */
  effective: ModelTier | null;
  /** The thinking level each tier runs at (TIER_THINKING: Fast = low, Best = high), set by the instance on every model and plan,
   *  so the per-chat Thinking switch has no effect. Absent on older images. */
  levels?: Partial<Record<ModelTier, ThinkingLevel>>;
  /** The thinking level of Default (no pick): medium. Absent on older images. */
  defaultLevel?: ThinkingLevel;
}

/**
 * The chat's context window and usage (`GET /hermes-cloud/sessions/<id>/context`, also pushed as the `context.usage` stream
 * event after every model call). `used_tokens` is the provider's own count of the last call's whole prompt (cache and images
 * included) when `source` is "exact"; an estimate (upstream's pre-request figure, a compaction's after-figure, a count of the
 * stored messages after a rewind) otherwise. Anything the data does not hold is null ("Not reported"). python/hermes_cloud/context_meter.py.
 */
export interface ContextMeter {
  v: 2;
  session_id: string;
  source: "exact" | "estimate" | "none";
  /** "rewind": the history changed since the last call (the figure is re-counted from the stored messages). */
  stale: "rewind" | null;
  updated_at: number | null;
  used_tokens: number | null;
  window_tokens: number;
  /** Where Vixi summarizes earlier messages on its own (effective for this chat, clamped to window). */
  compact_at_tokens: number;
  /** The account default compaction trigger for this model (before any per-chat override). */
  compact_at_default?: number;
  /** Per-chat override in tokens when the user customized this chat, else null/undefined (follows Settings). */
  compact_at_override?: number | null;
  percent: number | null;
  percent_to_compaction: number | null;
  /** Images in the context now, and what one costs (learned by the instance from provider usage). */
  images: number;
  image_tokens_each: number;
  /** The model the chat is on now (the picker's, else the last call's) and the one the last call ran on. */
  model: string | null;
  model_last?: string | null;
  /** `input_tokens` is the whole prompt; `fresh_tokens` = input minus cache reads and writes. Cost from the dated price table; null = no price. */
  last_call: { input_tokens: number; fresh_tokens: number; cache_read_tokens: number; cache_write_tokens: number; output_tokens: number; total_tokens: number; cost_usd: number | null } | null;
  /** The last prompt split into system prompt + tool schemas / conversation / images: estimated shares scaled to the exact total. */
  breakdown: { system_tools: number; messages: number; images: number } | null;
  breakdown_source: "estimate";
  /** Sums over the chat's calls. `input` counts the whole prompt (cached included); thinking tokens are in `output`. */
  totals: { input: number; fresh: number; output: number; total: number; cache_read: number; cache_write: number; reasoning: number; calls: number; cost_usd: number | null; cost_approx: boolean } | null;
  /** The chat's helpers (subagents, nested included), summed: spend only, never part of the context figure. null = none. */
  helpers?: { sessions: number; input: number; fresh: number; output: number; total: number; cache_read: number; cache_write: number; cost_usd: number | null; cost_approx: boolean } | null;
  compactions: { count: number; last: { at: number; kind: string; reason: string; before: number | null; after: number | null } | null };
  cache_ttl_s: number;
  cache_warm: boolean;
}
