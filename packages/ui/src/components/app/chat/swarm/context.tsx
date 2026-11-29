"use client";
// The open chat's swarm runs for the Run cards: the store (fed by chat.tsx), where each card goes, the paired
// computers (device chips), and the actions (stop, steer, answer, transcript) with their error toasts.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  allNeeds, buildTree, effectiveRunStatus, emptySwarm, isSwarmRunActive, ROOT_KEY,
  type ComputerNode, type DeviceStore, type HermesClient, type MemberKey, type Need, type SessionMessage, type SwarmState, type Tree, type UiSwarmApproval,
} from "@hermes/client";
import type { UiMessage } from "../../../../lib/chat";
import { EMPTY_INDEX, goalTitle, resultText, swarmIndex, type SwarmIndex, type SwarmStore } from "../../../../lib/swarm-ui";
import { getHost } from "../../../../platform/host";
import { useT } from "../../../i18n/provider";
import { useDeviceStore, useDevices } from "../../use-devices";
import { useTeamFocus, type TeamFocus } from "../team/focus";
import { keepWatching } from "../team/wire";
import { answerHelperAsk } from "./answer";

export interface SwarmActions {
  stopAll: (runId: string) => Promise<boolean>;
  stopMember: (runId: string, memberId: string) => Promise<boolean>;
  steer: (runId: string, memberId: string, text: string) => Promise<boolean>;
  answer: (runId: string, messageId: number, text: string, to: string) => Promise<boolean>;
  resume: (runId: string) => Promise<boolean>;
  transcript: (runId: string, memberId: string) => Promise<SessionMessage[]>;
  /** A helper's approval ask from the run snapshot (POST runs/<id>/approvals): works after the root turn ended. */
  approve: (runId: string, requestId: string, choice: "once" | "session" | "deny", reason?: string) => Promise<boolean>;
  /**
   * Answers a helper's ask from any view (§14.1): the device check first (Face ID / Touch ID on installed apps), then the
   * swarm route (works during and after the root turn). "elsewhere" = already settled on another screen.
   */
  answerHelper: (a: UiSwarmApproval & { runId: string }, choice: "once" | "session" | "deny", reason?: string) => Promise<AnswerOutcome>;
  /** Live text for a helper whose chat is open (§14.3, renewed while mounted); returns the stop function. */
  watch: (runId: string, memberId: string) => () => void;
  /**
   * The helper chat's composer (§14.4): text to that helper only. `delivered` = its model sees it on its next step;
   * `finished` = it is already done (409), so nothing was sent (offer the main chat instead).
   */
  steerHelper: (runId: string, memberId: string, text: string) => Promise<{ ok: boolean; delivered: boolean | null; finished: boolean }>;
}
export type AnswerOutcome = "ok" | "elsewhere" | "error" | "cancelled";
/** A steer's reply (§14.4): true = the helper's model has it; false = it reads it on its next step (also `pending: true`:
 *  the gateway took it but did not confirm it yet); null = an older instance that does not say. */
export function steerDelivered(r: { delivered?: unknown; pending?: unknown } | null | undefined): boolean | null {
  if (r?.pending === true) return false;
  return typeof r?.delivered === "boolean" ? r.delivered : null;
}
/** The main chat's own state for the tree's root row (the page knows it). */
export interface RootInfo { status: "idle" | "running" | "waiting"; activity: string | null }
/**
 * `chatApprovals`: request ids the chat already shows as live approval cards (the run card does not repeat them).
 * `tree`: Vixi and every helper of the chat (team/team-tree.tsx); `needs`: every open helper ask, oldest first.
 */
interface Ctx {
  state: SwarmState; index: SwarmIndex; nodes: readonly ComputerNode[] | null; actions: SwarmActions | null; chatApprovals: ReadonlySet<string>;
  tree: Tree; needs: Array<Need & { key: MemberKey }>; focus: TeamFocus;
}

const EMPTY_STATE = emptySwarm();
const NO_IDS: ReadonlySet<string> = new Set();
const EMPTY_TREE = buildTree(EMPTY_STATE, { status: "idle", activity: null });
const NO_NEEDS: Array<Need & { key: MemberKey }> = [];
const NO_FOCUS: TeamFocus = { focus: ROOT_KEY, open: () => undefined, up: () => undefined, close: () => undefined, origin: null };
const SwarmCtx = createContext<Ctx>({ state: EMPTY_STATE, index: EMPTY_INDEX, nodes: null, actions: null, chatApprovals: NO_IDS, tree: EMPTY_TREE, needs: NO_NEEDS, focus: NO_FOCUS });
export const useSwarm = () => useContext(SwarmCtx);

// Paired computers (chip names and OS) come from the account's DeviceStore (AppRoot owns it, presence events and its
// slow poll keep it live; never module state, so a second account never sees the first one's computers). While a run
// with devices is going it is refreshed every 15 s for the node payload's `screen` lease (docs/SWARM.md §5).
export const SWARM_NODES_POLL_MS = 15_000;
export function useSwarmNodes(store: Pick<DeviceStore, "refresh">, computers: readonly ComputerNode[] | null, live: boolean): readonly ComputerNode[] | null {
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void store.refresh().catch((e: unknown) => { console.warn("[swarm] refresh failed:", e); });
    }, SWARM_NODES_POLL_MS);
    return () => clearInterval(timer);
  }, [store, live]);
  return computers;
}

/** Messages reused while no delegate_task call changed, so streaming text doesn't recompute the card slots. */
function useDelegateSig(messages: UiMessage[]): string {
  let sig = "";
  for (const m of messages) if (m.role === "assistant") for (const t of m.tools) if (t.name === "delegate_task") sig += `${m.id}:${t.id}:${t.callId ?? ""}:${t.startedAt ?? ""}|`;
  return sig;
}

/** How many of a chat's newest helper runs the tray lists in full; older finished runs fold into one row. (The old rule, "ended before the
 *  person's last message", hid EVERY helper when a chat was reopened, because the last user row can be one the platform wrote after the
 *  helpers finished: the tray, which is how helpers are reached, came back empty. Owner, 2026-11-25.) */
const KEEP_RUNS = 4;
export function foldRunsBefore(state: { runs: Record<string, { createdAt?: number | null }> }): number | null {
  const starts = Object.values(state.runs).map((r) => r.createdAt ?? 0).filter((n) => n > 0).sort((a, b) => b - a);
  return starts.length > KEEP_RUNS ? starts[KEEP_RUNS - 1]! : null;
}

export function SwarmProvider({ store, client, messages, onError, root, foldBefore: _foldBefore = null, children }: {
  store: SwarmStore; client: HermesClient; messages: UiMessage[]; onError: (e: unknown) => void;
  /** The main chat's own state (the tree's root row). */
  root?: RootInfo;
  /** Runs that finished before this time (ms; the person's last message) fold into one "N finished helpers" row. */
  foldBefore?: number | null;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const tp = useT("app.chat.page");
  const ts = useT("app.chat.swarm");
  const focus = useTeamFocus();
  const rootStatus = root?.status ?? "idle";
  const rootActivity = root?.activity ?? null;
  const rootName = ts("team.root");
  // Structural sharing: unchanged nodes keep their object, so memoised rows skip unrelated updates.
  const prevTree = useRef<Tree | null>(null);
  const tree = useMemo(() => {
    const t = buildTree(state, { status: rootStatus, activity: rootActivity }, prevTree.current, { rootName, title: goalTitle, result: resultText, foldBefore: foldRunsBefore(state) });
    prevTree.current = t;
    return t;
  }, [state, rootStatus, rootActivity, rootName]);
  const needs = useMemo(() => allNeeds(state), [state]);
  const runs = useMemo(() => Object.values(state.runs), [state.runs]);
  const sig = useDelegateSig(messages);
  const msgs = useRef(messages);
  msgs.current = messages;
  const runSig = runs.map((r) => `${r.id}:${r.callId ?? ""}:${r.createdAt ?? ""}:${Object.keys(r.members).length}`).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const index = useMemo(() => swarmIndex(msgs.current, runs), [sig, runSig]);
  const withNodes = runs.filter((r) => Object.values(r.members).some((m) => !!m.node));
  const deviceStore = useDeviceStore();
  const { computers } = useDevices();
  const nodes = useSwarmNodes(deviceStore, computers, withNodes.some((r) => isSwarmRunActive(effectiveRunStatus(r))));
  const err = useRef(onError);
  err.current = onError;

  const guard = useCallback(async (f: () => Promise<unknown>): Promise<boolean> => {
    try { await f(); return true; } catch (e) { err.current(e); return false; }
  }, []);
  const actions = useMemo<SwarmActions>(() => ({
    stopAll: (runId) => guard(() => client.swarm.stopRun(runId)),
    stopMember: (runId, mid) => guard(() => client.swarm.stopMember(runId, mid)),
    steer: async (runId, mid, text) => {
      const ok = await guard(() => client.swarm.steer(runId, mid, text));
      if (ok) store.local(runId, { from_id: "user", to_id: mid, kind: "steer", body: text });
      return ok;
    },
    answer: async (runId, messageId, text, to) => {
      const ok = await guard(() => client.swarm.answer(runId, messageId, text));
      if (ok) store.local(runId, { from_id: "user", to_id: to, kind: "answer", body: text, reply_to: messageId });
      return ok;
    },
    resume: (runId) => guard(() => client.swarm.resume(runId)),
    transcript: async (runId, mid) => {
      const r = await client.swarm.transcript(runId, mid);
      return (Array.isArray(r?.messages) ? r.messages : []) as SessionMessage[];
    },
    approve: async (runId, requestId, choice, reason) => {
      try { await client.swarm.approve(runId, requestId, choice, reason); store.reload(runId); return true; } catch (e) {
        // 404 not_pending: answered elsewhere or timed out; the card goes with the next snapshot.
        store.reload(runId);
        if ((e as { status?: number }).status !== 404) err.current(e);
        return false;
      }
    },
    // One answer path (swarm/answer.ts): the device check, then the swarm route, which settles the ask during the root
    // turn or after it (helpers mostly ask after); 404/409 = settled on another screen.
    answerHelper: (a, choice, reason) => answerHelperAsk({ client, host: getHost(), store, confirmTitle: tp("confirmDevice"), onError: (e) => err.current(e) }, a, choice, reason),
    watch: (runId, mid) => keepWatching(client, runId, mid),
    steerHelper: async (runId, mid, text) => {
      try {
        const r = await client.swarm.steer(runId, mid, text) as { delivered?: unknown; pending?: unknown };
        store.local(runId, { from_id: "user", to_id: mid, kind: "steer", body: text });
        return { ok: true, delivered: steerDelivered(r), finished: false };
      } catch (e) {
        const x = e as { status?: number; code?: string; body?: { error?: string } };
        // 409 `finished`: it finished, or closed steering to finish, while this went out: nothing was stored. The chat
        // shows it finished (fresh run state) and the caller offers the main chat instead.
        if (x.status === 409) { store.reload(runId); return { ok: false, delivered: null, finished: true }; }
        err.current(e);
        return { ok: false, delivered: null, finished: false };
      }
    },
  }), [client, guard, store, tp]);

  // Approval cards the chat shows itself (a live root turn): the run card leaves those out. A helper's card the bubble
  // shows stays the bubble's in every state: once answered there it must not come back under the run card as a second,
  // still-open card (the store may list the ask a moment longer) and then a second result card.
  const apSig = messages.map((m) => (m.approvals ?? []).filter(inBubble).map((a) => a.requestId ?? "").join(",")).join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const chatApprovals = useMemo<ReadonlySet<string>>(() => new Set(msgs.current.flatMap((m) => (m.approvals ?? []).filter((a) => inBubble(a) && a.requestId).map((a) => a.requestId!))), [apSig]);
  const value = useMemo<Ctx>(() => ({ state, index, nodes, actions, chatApprovals, tree, needs, focus }), [state, index, nodes, actions, chatApprovals, tree, needs, focus]);
  return <SwarmCtx.Provider value={value}>{children}</SwarmCtx.Provider>;
}

/** An approval the chat's own bubble shows: a waiting one, or a helper's in any state. */
export const inBubble = (a: { state?: string; helper?: unknown }): boolean => !!a.helper || a.state === "pending" || a.state === "sending";

/** Ticks once a second while `on` (the elapsed timer of a running card). */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
