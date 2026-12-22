import { msg, type Msg } from "gt-i18n";

import type { CheckupReason } from "../core/inbox.ts";
import type { MemoryKind } from "../core/ops.ts";
import type { WeightTier } from "../core/plasticity.ts";
import type { ExclusionReason, SeedSource, WhyNot } from "../core/retrieval.ts";
import type { MemoryState } from "../core/views.ts";
import type { IconName, Tone } from "./icons.tsx";

/** Resolves a `msg(...)` message to the active locale (host app: its locale; standalone: source English). */
export type Translate = (message: string | Msg) => string;

export const KIND_LABELS: Readonly<Record<MemoryKind, string | Msg>> = {
  relation: msg({ context: "memory kind" })`Relation`,
  preference: msg({ context: "memory kind" })`Preference`,
  fact: msg({ context: "memory kind" })`Fact`,
  rule: msg({ context: "memory kind" })`Rule`,
  procedure: msg({ context: "memory kind" })`Procedure`,
  decision: msg({ context: "memory kind" })`Decision`,
  insight: msg({ context: "memory kind" })`Insight`,
};

export const TIER_LABELS: Readonly<Record<WeightTier, string | Msg>> = {
  core: msg({ context: "memory strength" })`Core`,
  hot: msg({ context: "memory strength" })`Strong`,
  warm: msg({ context: "memory strength" })`Steady`,
  cool: msg({ context: "memory strength" })`Fading`,
  dormant: msg({ context: "memory strength" })`Dormant`,
};

export const STATE_OPTIONS: ReadonlyArray<{
  readonly value: MemoryState;
  readonly label: string | Msg;
}> = [
  { value: "active", label: msg({ context: "memory filter" })`Active` },
  { value: "superseded", label: msg({ context: "memory filter" })`Replaced` },
  { value: "archived", label: msg({ context: "memory filter" })`Archived` },
];

export const EXCLUSION_LABELS: Readonly<Record<ExclusionReason, string | Msg>> = {
  inactive: msg("Not active"),
  scope: msg("Out of scope"),
  sensitive: msg("Too sensitive"),
  excluded: msg("Already in context"),
  low_relevance: msg("Not relevant enough to the query"),
  budget: msg("Over token budget"),
  redundant: msg("Repeats an included memory"),
  entity_cap: msg("Too many about the same thing"),
};

export const WHY_NOT_LABELS: Readonly<Record<WhyNot["reason"], string | Msg>> = {
  not_found: msg("No matching memory"),
  inactive: msg("Not active"),
  scope: msg("Out of scope"),
  sensitive: msg("Too sensitive"),
  not_reached: msg("Not reached by the query"),
  budget: msg("Over token budget"),
  redundant: msg("Repeats an included memory"),
  entity_cap: msg("Too many about the same thing"),
  excluded: msg("Already in context"),
  included: msg("Included"),
};

export const SEED_SOURCE_LABELS: Readonly<Record<SeedSource, string | Msg>> = {
  bm25: msg({ context: "recall seed source: keyword search" })`BM25`,
  trigram: msg({ context: "recall seed source: fuzzy text match" })`Trigram`,
  vector: msg({ context: "recall seed source: embedding similarity" })`Vector`,
  linker: msg({ context: "recall seed source: entity named in the query" })`Linker`,
  sticky: msg({ context: "recall seed source: current repo" })`Sticky`,
};

export const CHECKUP_REASONS: Readonly<Record<CheckupReason, string | Msg>> = {
  disputed: msg("Something newer contradicts this. Still true?"),
  dismissed: msg("Agents keep being told this is wrong. Still true?"),
  stale: msg("Agents still rely on this. Still true?"),
  fading: msg("You confirmed this, but nothing has used it for a while. Keep it?"),
  pin_due: msg("You pinned this a while ago. Keep it pinned?"),
  pin_overflow: msg("You have more pins than agents are shown. Keep this one pinned?"),
};

export const CHECKUP_MARKS: Readonly<
  Record<CheckupReason, { readonly icon: IconName; readonly tone: Tone }>
> = {
  disputed: { icon: "warning", tone: "warning" },
  dismissed: { icon: "question", tone: "warning" },
  stale: { icon: "clock", tone: "neutral" },
  fading: { icon: "down", tone: "neutral" },
  pin_due: { icon: "pin", tone: "accent" },
  pin_overflow: { icon: "pin", tone: "accent" },
};

const OP_LABELS: Readonly<
  Record<string, { readonly icon: IconName; readonly tone: Tone; readonly label: string | Msg }>
> = {
  "memory.assert": { icon: "plus", tone: "accent", label: msg("Remembered") },
  "memory.supersede": { icon: "edit", tone: "accent", label: msg("Replaced") },
  "memory.retract": { icon: "archive", tone: "neutral", label: msg("Archived or restored") },
  reinforce: { icon: "up", tone: "success", label: msg("Reinforced") },
  decay: { icon: "down", tone: "neutral", label: msg("Weakened") },
  pin: { icon: "pin", tone: "accent", label: msg("Pin changed") },
  merge: { icon: "merge", tone: "teal", label: msg("Merged") },
  forget: { icon: "x", tone: "danger", label: msg("Erased") },
  "entity.upsert": { icon: "entity", tone: "teal", label: msg("Entity updated") },
  "entity.place": { icon: "move", tone: "neutral", label: msg("Moved on the map") },
  use: { icon: "target", tone: "accent", label: msg("Recalled") },
  feedback: { icon: "check", tone: "success", label: msg("Reviewed") },
  "memory.compress": { icon: "condense", tone: "teal", label: msg("Condensed") },
  "scope.hibernate": { icon: "moon", tone: "neutral", label: msg("Put to sleep") },
  "scope.wake": { icon: "sun", tone: "warning", label: msg("Woken up") },
  "link.upsert": { icon: "link", tone: "teal", label: msg("Linked") },
  "link.remove": { icon: "unlink", tone: "neutral", label: msg("Unlinked") },
};

export const opLabel = (type: string) =>
  OP_LABELS[type] ?? { icon: "dot" as const, tone: "neutral" as const, label: type };

export const KIND_ICONS: Readonly<Record<MemoryKind, IconName>> = {
  relation: "link",
  preference: "heart",
  fact: "document",
  rule: "shield",
  procedure: "steps",
  decision: "decision",
  insight: "spark",
};

/** Kinds that steer an agent stand out from the ones that only inform it. */
export const KIND_TONES: Readonly<Record<MemoryKind, Tone>> = {
  relation: "teal",
  preference: "accent",
  fact: "neutral",
  rule: "warning",
  procedure: "teal",
  decision: "success",
  insight: "accent",
};
