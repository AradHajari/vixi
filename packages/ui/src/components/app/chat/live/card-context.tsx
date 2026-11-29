"use client";
// One card's local state, shared by its nodes: the values the user has edited (not sent yet), the click path, and
// whether the card takes clicks right now.
import { createContext, useContext } from "react";
import type { UiAction, UiCard, UiCardState } from "@hermes/protocol";

export interface CardApi {
  card: UiCardState;
  spec: UiCard;
  /** Defaults + the user's local edits. */
  values: Record<string, unknown>;
  setValue: (id: string, v: unknown) => void;
  /** Form field id → error key, shown after a submit attempt. */
  errors: Record<string, string>;
  /** Presses an action (validates, checks the version, sends the click line). `extra` = a picked option. */
  act: (actionId: string, extra?: Record<string, unknown>) => void;
  action: (id: string) => UiAction | undefined;
  /** Clicks are accepted (not final, not waiting, Vixi not mid-turn). */
  canAct: boolean;
  /** Inputs can still change (the card is not final). */
  editable: boolean;
  /** A click on this card is waiting for Vixi. */
  waiting: boolean;
  /** The action that click pressed (its button shows the spinner), else null. */
  sent: string | null;
}

export const CardCtx = createContext<CardApi | null>(null);
export function useCard(): CardApi {
  const c = useContext(CardCtx);
  if (!c) throw new Error("live node outside a card");
  return c;
}
