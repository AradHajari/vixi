// What every node inside one live card reads: the spec, current input values, lock state and the action sender.
import type { UiAction, UiCard, UiTone } from "@hermes/protocol";
import { uiChildren } from "@hermes/protocol";
import { createContext, useContext } from "react";
import { colors } from "@/theme";
import { lt } from "./strings";

// ── Card scope (what every node inside one card reads) ───────────────────────
export interface CardScope {
  spec: UiCard;
  cardId: string;
  values: Record<string, unknown>;
  setValue: (id: string, v: unknown) => void;
  /** Inputs and buttons are inert (done, waiting, stale, read-only or not stored yet). */
  locked: boolean;
  compact: boolean;
  /** Form errors to show (after a submit attempt). */
  errors: Record<string, string>;
  /** Sends the action: true, or why it was refused (shown by hold-to-confirm). */
  act: (a: UiAction, extra?: Record<string, unknown>) => true | string;
  actions: Map<string, UiAction>;
  /** The action that was pressed and is waiting for the agent. */
  pressed: string | null;
  waiting: boolean;
}
export const Scope = createContext<CardScope | null>(null);
export const useCard = () => useContext(Scope)!;

/** The `Pill` tone for a card's state badge: green only when done, amber for caution, red for failure, a spinner while working. */
export const tonePill = (t?: UiTone): "dim" | "ok" | "warn" | "bad" | "busy" => (t === "success" ? "ok" : t === "warning" ? "warn" : t === "danger" ? "bad" : t === "working" ? "busy" : "dim");

/**
 * One stable colour per branch lane, shared by commit_graph and diff (ours = lane 0, theirs = lane 1, an edit = lane 2).
 * Mid-tone hues that read as lines and as 12 % tints on both the light and the dark paper.
 */
export const BRANCH_COLORS = ["#7C6CFF", "#0EA5E9", "#F59E0B", "#10B981"] as const;
/** The lane's colour from the theme tokens (iris, info, amber, green), read at render so it follows the theme. */
export const branchColor = (lane: number): string => [colors.accent, colors.info, colors.warning, colors.success][((lane % 4) + 4) % 4]!;

export function errorText(code: string, spec: UiCard, fieldId: string): string {
  const f = findField(spec, fieldId);
  if (code === "min") return lt("min", { n: f?.min ?? "" });
  if (code === "max") return lt("max", { n: f?.max ?? "" });
  if (code === "required" || code === "number" || code === "tooLong" || code === "option") return lt(code);
  return lt("required");
}
function findField(spec: UiCard, id: string) {
  const walk = (ns: UiCard["body"]): { min?: number; max?: number } | undefined => {
    for (const n of ns) {
      for (const kids of uiChildren(n)) { const r = walk(kids); if (r) return r; }
      if (n.type === "form") { const f = n.fields.find((x) => x.id === id); if (f) return f; }
    }
    return undefined;
  };
  return walk(spec.body);
}

