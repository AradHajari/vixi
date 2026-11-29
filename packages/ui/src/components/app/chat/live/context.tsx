"use client";
// Live cards across the whole thread: every ui_show / ui_update call of the session folded into each card's latest
// state (an update in a later turn re-renders the card shown earlier), plus the click path back to the agent.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cardIndex, connectAskOf, foldCards, type ConnectAsk, type UiCardState } from "@hermes/protocol";
import type { ToolCall } from "@hermes/client";
import type { UiMessage } from "../../../../lib/chat";
import { isUiTool } from "./logic";

export interface LiveIndex {
  /** Latest state per card id. */
  cards: ReadonlyMap<string, UiCardState>;
  /** ui_show call id → its card (where the card renders). */
  byCall: ReadonlyMap<string, UiCardState>;
  /** Tool call id → its Connect card (a result carrying `connect`), with what auto-continue needs to know. */
  connect: ReadonlyMap<string, ConnectInfo>;
}
export interface ConnectInfo {
  ask: ConnectAsk;
  /** The newest card for this app in the whole chat (only it may continue the task). */
  latest: boolean;
  /** Its turn is the chat's last assistant turn, and nothing was typed after it. */
  turnIsLast: boolean;
  laterUserTurn: boolean;
  calledAt: number | null;
  /** Stable across reloads (the provider call id when known): the "send once" / "saw it off" marks use it. */
  key: string;
}
export interface LiveActions {
  /** Sends a user message on this chat (the click line). False when it could not be sent (Vixi is busy). */
  send: (text: string) => boolean;
  /** Vixi is running a turn: cards take no clicks until it is done. */
  busy: boolean;
  /** Card id → the version a click was sent for (its buttons spin until the card moves on or the turn ends). */
  pending: ReadonlyMap<string, number>;
  markPending: (cardId: string, version: number) => void;
}

const EMPTY: LiveIndex = { cards: new Map(), byCall: new Map(), connect: new Map() };
const IndexCtx = createContext<LiveIndex>(EMPTY);
const ActionsCtx = createContext<LiveActions | null>(null);

export const useLiveIndex = () => useContext(IndexCtx);
export const useLiveActions = () => useContext(ActionsCtx);

/** The thread's ui_* calls, reusing the previous array while none of them changed (streaming text doesn't re-fold). */
function useUiCalls(messages: UiMessage[]): ToolCall[] {
  const prev = useRef<ToolCall[]>([]);
  const next: ToolCall[] = [];
  for (const m of messages) for (const t of m.tools) if (isUiTool(t.name)) next.push(t);
  const same = next.length === prev.current.length && next.every((c, i) => c === prev.current[i]);
  if (!same) prev.current = next;
  return prev.current;
}

/** Every Connect card of the thread (the first ask per app per turn, like withCards renders them). */
export function connectIndex(messages: UiMessage[]): Map<string, ConnectInfo> {
  let lastAssistant = -1;
  let lastUser = -1;
  messages.forEach((m, i) => { if (m.role === "assistant") lastAssistant = i; else lastUser = i; });
  const out = new Map<string, ConnectInfo>();
  const newest = new Map<string, string>();
  messages.forEach((m, i) => {
    if (m.role !== "assistant") return;
    const seen = new Set<string>();
    for (const t of m.tools) {
      const ask = connectAskOf(t.result?.json);
      if (!ask || seen.has(ask.id)) continue;
      seen.add(ask.id);
      newest.set(ask.id, t.id);
      out.set(t.id, {
        ask, latest: false, turnIsLast: i === lastAssistant, laterUserTurn: lastUser > i,
        calledAt: t.startedAt ?? t.endedAt ?? m.startedAt ?? null, key: t.callId ?? t.id,
      });
    }
  });
  for (const id of newest.values()) out.get(id)!.latest = true;
  return out;
}

/** connectIndex, reusing the previous map while nothing a card reads changed (streaming text doesn't re-render cards). */
function useConnectIndex(messages: UiMessage[]): ReadonlyMap<string, ConnectInfo> {
  const prev = useRef<{ sig: string; map: ReadonlyMap<string, ConnectInfo> }>({ sig: "", map: new Map() });
  const next = connectIndex(messages);
  const sig = [...next].map(([id, c]) => `${id}:${c.ask.id}:${c.ask.need}:${c.ask.reason ?? ""}:${c.latest}:${c.turnIsLast}:${c.laterUserTurn}:${c.calledAt}:${c.key}`).join("|");
  if (sig !== prev.current.sig) prev.current = { sig, map: next };
  return prev.current.map;
}

export function LiveCardsProvider({ messages, streaming, send, children }: {
  messages: UiMessage[]; streaming: boolean; send: (text: string) => boolean; children: ReactNode;
}) {
  const calls = useUiCalls(messages);
  const connect = useConnectIndex(messages);
  const index = useMemo<LiveIndex>(() => {
    if (!calls.length) return connect.size ? { ...EMPTY, connect } : EMPTY;
    const cards = foldCards(calls);
    return { cards, byCall: cardIndex(cards).byCall, connect };
  }, [calls, connect]);

  const [pending, setPending] = useState<ReadonlyMap<string, number>>(() => new Map());
  // A click is answered when its card moves to a new version, or when the turn it started ends.
  useEffect(() => {
    if (!pending.size) return;
    const left = [...pending].filter(([id, v]) => index.cards.get(id)?.version === v);
    if (left.length !== pending.size) setPending(new Map(left));
  }, [index, pending]);
  const wasBusy = useRef(streaming);
  useEffect(() => {
    if (wasBusy.current && !streaming) setPending((p) => (p.size ? new Map() : p));
    wasBusy.current = streaming;
  }, [streaming]);
  const markPending = useCallback((id: string, v: number) => setPending((p) => new Map(p).set(id, v)), []);

  const actions = useMemo<LiveActions>(() => ({ send, busy: streaming, pending, markPending }), [send, streaming, pending, markPending]);
  return (
    <IndexCtx.Provider value={index}>
      <ActionsCtx.Provider value={actions}>{children}</ActionsCtx.Provider>
    </IndexCtx.Provider>
  );
}

/** Renders the static fixtures gallery (and tests) without a chat: cards from these calls, clicks go to `onSend`. */
export function LiveCardsStatic({ calls, onSend, children }: { calls: ToolCall[]; onSend?: (text: string) => void; children: ReactNode }) {
  const msgs = useMemo<UiMessage[]>(() => [{ id: "fx", role: "assistant", content: "", tools: calls, status: "done" }], [calls]);
  const send = useCallback((t: string) => { onSend?.(t); return true; }, [onSend]);
  return <LiveCardsProvider messages={msgs} streaming={false} send={send}>{children}</LiveCardsProvider>;
}
