import type { MemoryKind, MemoryTier } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react-native";

export const MEMORY_KIND_LABELS: Readonly<Record<MemoryKind, string | Msg>> = {
  relation: msg({ context: "memory kind" })`Relation`,
  preference: msg({ context: "memory kind" })`Preference`,
  fact: msg({ context: "memory kind" })`Fact`,
  rule: msg({ context: "memory kind" })`Rule`,
  procedure: msg({ context: "memory kind" })`Procedure`,
  decision: msg({ context: "memory kind" })`Decision`,
  insight: msg({ context: "memory kind" })`Insight`,
};

export const MEMORY_TIER_LABELS: Readonly<Record<MemoryTier, string | Msg>> = {
  core: msg({ context: "memory strength" })`Core`,
  hot: msg({ context: "memory strength" })`Strong`,
  warm: msg({ context: "memory strength" })`Steady`,
  cool: msg({ context: "memory strength" })`Fading`,
  dormant: msg({ context: "memory strength" })`Dormant`,
};

/** `repo:github.com/a/b` reads as `github.com/a/b`; a bare scope such as `global` stays. */
export function memoryScopeLabel(scope: string): string {
  const separator = scope.indexOf(":");
  return separator === -1 ? scope : scope.slice(separator + 1) || scope;
}
