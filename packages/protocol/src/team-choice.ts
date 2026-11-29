// Smart team or Full team (QA-023, docs/SWARM.md §8a). On the Free and Plus plans, before a chat launches multi-agent
// work (a research team, parallel helpers), the person picks how big the team is: 20 s, default Smart team. Smart team =
// sized to the need (never a fixed full team), still multi-agent when the work parallelises. Pro and organization plans
// are never asked. The card is an ordinary swarm run question (`meta.choice`) answered with "smart" or "full", so it
// shows on every device, counts down with the answer timer and restores after a refresh.
import type { PlanId } from "./billing.ts";

export type TeamChoiceMode = "smart" | "full";
/** The two answers, in card order (Smart team first: it is the recommended default). */
export const TEAM_CHOICE_OPTIONS: readonly TeamChoiceMode[] = ["smart", "full"];
/** Most helpers a Smart team may use in one turn (nested helpers included), per gated plan. */
export const SMART_TEAM_CAP: Readonly<Partial<Record<PlanId, number>>> = { free: 3, plus: 4 };
/** Seconds the person has before the default (Smart team) is taken. */
export const TEAM_CHOICE_SECONDS = 20;
export const TEAM_CHOICE_KIND = "swarm_mode";

/** Is this plan asked before multi-agent work? */
export function teamChoiceGated(plan: PlanId): boolean {
  return SMART_TEAM_CAP[plan] !== undefined;
}

/** What the question card carries (`meta.choice` of the run question). */
export interface TeamChoiceMeta {
  kind: typeof TEAM_CHOICE_KIND;
  plan: PlanId;
  /** Helpers a Smart team may use this turn. */
  cap: number;
  /** Helpers the agent planned. */
  requested: number;
  /** Rough cost as "times a normal answer" (the lead plus one answer per helper). */
  fullX: number;
  smartX: number;
  /** Percent of today's allowance already used, when it is at the warning line (75 %) or above; else null. */
  nearLimit: number | null;
}

/** The choice that was made, kept on the run (`runs.spec.choice`, `swarm.run.choice`) and shown on the run card. */
export interface TeamChoice {
  mode: TeamChoiceMode;
  /** Smart team: helpers allowed this turn; Full team: null. */
  cap: number | null;
  /** Helpers started under the choice so far. */
  used: number;
  plan: string | null;
  /** user | timer | default (Stop / nobody and nothing ticking). */
  via: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

/** The card data of a question's `meta`, or null when the question is not a team choice. */
export function parseTeamChoiceMeta(meta: unknown): TeamChoiceMeta | null {
  const c = isObj(meta) ? meta.choice : null;
  if (!isObj(c) || c.kind !== TEAM_CHOICE_KIND) return null;
  const cap = int(c.cap), requested = int(c.requested);
  if (cap === null || requested === null) return null;
  return {
    kind: TEAM_CHOICE_KIND, plan: (typeof c.plan === "string" ? c.plan : "free") as PlanId, cap, requested,
    fullX: int(c.fullX) ?? requested + 1, smartX: int(c.smartX) ?? Math.min(requested, cap) + 1, nearLimit: int(c.nearLimit),
  };
}

/** The made choice from a run payload (`choice`) or a stored run (`spec.choice`), or null. */
export function parseTeamChoice(run: unknown): TeamChoice | null {
  const r = isObj(run) ? run : {};
  const c = isObj(r.choice) ? r.choice : isObj(r.spec) && isObj(r.spec.choice) ? r.spec.choice : null;
  if (!c || (c.mode !== "smart" && c.mode !== "full")) return null;
  return { mode: c.mode, cap: int(c.cap), used: int(c.used) ?? 0, plan: typeof c.plan === "string" ? c.plan : null, via: typeof c.via === "string" ? c.via : null };
}

/** An answer text to a mode (anything but "full" is the cheaper way). */
export function teamChoiceModeOf(answer: string): TeamChoiceMode {
  return answer.trim().toLowerCase() === "full" ? "full" : "smart";
}
