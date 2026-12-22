/**
 * Two clocks. Strength R fades from the last use (FSRS-4.5-style stability and power-law
 * forgetting); truth V halves from the last evidence, so being recalled often never makes a
 * statement true. Plus Hebbian co-activation. Pure math.
 */
import type { MemoryKind } from "./ops.ts";

export const DAY_MS = 86_400_000;

const FACTOR = 19 / 81;
const DECAY = -0.5;

export const SPACING = { g: 3.0, beta: 0.2, gamma: 1.0 } as const;

/** Importance by how an item was learned. */
export const IMPORTANCE = {
  user: 0.9,
  agent: 0.7,
} as const;

/** Reinforcement quality `q` by event. */
export const QUALITY = {
  userStatement: 1.0,
  agentRemember: 0.8,
  passiveMention: 0.6,
  recalledUsed: 0.3,
  recalledUnused: 0.02,
} as const;

/** Days until retrievability falls to 0.9, for a new item of importance `I`. */
export const initialStability = (importance: number): number => 2.0 * (0.5 + importance);

/** R(dt) = (1 + 19/81 · dt/S)^-0.5, so R(S) = 0.9. */
export const retrievability = (elapsedDays: number, stability: number): number => {
  if (stability <= 0) return 0;
  return (1 + FACTOR * (Math.max(0, elapsedDays) / stability)) ** DECAY;
};

/**
 * Spacing-aware growth: S' = S · (1 + g·q·S^-β·(e^{γ(1-R)} - 1)). Reinforcing something that is
 * still fresh (R ≈ 1) barely moves it, so frequently repeated items do not run away.
 */
export const reinforceStability = (
  stability: number,
  retrievabilityNow: number,
  quality: number,
  params: { readonly g: number; readonly beta: number; readonly gamma: number } = SPACING,
): number =>
  stability *
  (1 +
    params.g *
      quality *
      stability ** -params.beta *
      (Math.exp(params.gamma * (1 - retrievabilityNow)) - 1));

/** Without confirmation, repetition alone never makes an item more stable than this (days). */
export const UNCONFIRMED_STABILITY_CAP = 30;

const TRUTH_HALF_LIFE_DAYS: Record<MemoryKind, number> = {
  insight: Number.POSITIVE_INFINITY,
  preference: 730,
  rule: 730,
  fact: 365,
  decision: 365,
  relation: 365,
  procedure: 270,
};

export const isIdentitySlot = (slot: string | null | undefined): boolean =>
  slot?.startsWith("identity.") === true;

export const truthHalfLife = (kind: MemoryKind, slot: string | null | undefined): number =>
  isIdentitySlot(slot) ? Number.POSITIVE_INFINITY : TRUTH_HALF_LIFE_DAYS[kind];

/** V = 2^(-(now - evidence_at) / H). */
export const truth = (elapsedDays: number, halfLifeDays: number): number =>
  Number.isFinite(halfLifeDays) ? 2 ** (-Math.max(0, elapsedDays) / halfLifeDays) : 1;

export interface PlasticState {
  readonly stab: number;
  readonly lastAt: number;
  readonly evidenceAt: number;
  readonly confirmedAt: number | null;
}

/** One reinforcement of quality `q` at `at`. Only a restatement counts as evidence; recall does not. */
export const reinforce = (state: PlasticState, at: number, q: number): PlasticState => {
  const grown = reinforceStability(
    state.stab,
    retrievability((at - state.lastAt) / DAY_MS, state.stab),
    q,
  );
  const confirmedAt = q >= QUALITY.userStatement ? at : state.confirmedAt;
  return {
    stab:
      confirmedAt === null
        ? Math.min(grown, Math.max(state.stab, UNCONFIRMED_STABILITY_CAP))
        : grown,
    lastAt: Math.max(state.lastAt, at),
    evidenceAt: q > QUALITY.recalledUsed ? Math.max(state.evidenceAt, at) : state.evidenceAt,
    confirmedAt,
  };
};

export const DISMISS_FACTOR = 0.5;
export const DISPUTED_STABILITY = 2;
const MIN_STABILITY = 0.05;

export const weakenStability = (stability: number, factor: number): number =>
  Math.max(MIN_STABILITY, stability * factor);

export interface WeightInput {
  readonly pinned: boolean;
  readonly origin: string;
  readonly importance: number;
  readonly stab: number | null;
  readonly lastAt: number | null;
  /** V in [0, 1]; 1 when omitted. */
  readonly truth?: number | undefined;
}

export const weightFloor = (input: Pick<WeightInput, "pinned" | "origin">): number =>
  input.pinned ? 1.0 : input.origin === "user" ? 0.15 : 0.0;

/** w = f + (1 - f) · I · R(dt) · V, in [0, 1]. */
export const weight = (input: WeightInput, now: number): number => {
  const floor = weightFloor(input);
  if (floor >= 1) return 1;
  const stability = input.stab ?? initialStability(input.importance);
  const elapsed = input.lastAt === null ? 0 : (now - input.lastAt) / DAY_MS;
  const strength = input.importance * retrievability(elapsed, stability) * (input.truth ?? 1);
  const value = floor + (1 - floor) * strength;
  return Math.min(1, Math.max(0, value));
};

export type WeightTier = "core" | "hot" | "warm" | "cool" | "dormant";

export const weightTier = (w: number, pinned: boolean): WeightTier => {
  if (pinned) return "core";
  if (w >= 0.6) return "hot";
  if (w >= 0.3) return "warm";
  if (w >= 0.1) return "cool";
  return "dormant";
};

/** w_ij ← w_ij + η(1 - w_ij)·a_i·a_j. */
export const hebbian = (current: number, a: number, b: number, rate = 0.1): number =>
  current + rate * (1 - current) * a * b;

/** Most ASSOC links one node keeps; the weakest is evicted past this. */
export const HEBBIAN_FAN_OUT = 24;
/** Hebbian pairs grow quadratically, so only the first few memories used together associate. */
export const HEBBIAN_MAX_IDS = 8;
