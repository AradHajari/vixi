// Swarm runs of the open chat on the Expo app (docs/SWARM.md §8): the same reducer as web (@hermes/client), fed by
// useChat's event taps, snapshots when a chat with helpers opens and when a turn ends. Read with useSwarmState().
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { applySwarmEvent, effectiveRunStatus, emptySwarm, isSwarmRunActive, mergeSnapshot, type SwarmState } from "@hermes/client";
import { isSwarmEventType } from "@hermes/protocol";
import { hermes } from "./hermes";

const REAL = /^run_[0-9a-f]{6,}$/i;
let state: SwarmState = emptySwarm();
let sid: string | null = null;
const subs = new Set<() => void>();
const set = (next: SwarmState) => { if (next === state) return; state = next; for (const f of subs) f(); polling(); };
// Helpers outlive the root turn (background runs, an approval after the turn ended): with no stream open their events
// only reach the journal, so a live run with no event for 4 s is re-read every 5 s (same rule as the web store).
let poll: ReturnType<typeof setInterval> | null = null;
let lastEvent = 0;
const liveRuns = () => Object.values(state.runs).filter((r) => REAL.test(r.id) && isSwarmRunActive(effectiveRunStatus(r)));
function polling() {
  const live = sid !== null && liveRuns().length > 0;
  // Only while the app is on screen: in the background nobody sees the board (it catches up on the way back, below).
  if (live && !poll) poll = setInterval(() => { if (AppState.currentState === "active" && Date.now() - lastEvent >= 4000) for (const r of liveRuns()) refreshRun(r.id, 0); }, 5000);
  else if (!live && poll) { clearInterval(poll); poll = null; }
}
const asked = new Set<string>();

/** Switches the store to chat `id`; `load` = the history has helpers (fetch its runs). */
export function swarmOpen(id: string | null, load: boolean) {
  if (id !== sid) { sid = id; asked.clear(); liveByTurn.clear(); publishLive(); set(emptySwarm()); }
  if (id && load && !asked.has("*")) {
    asked.add("*");
    void hermes.swarm.snapshots(id).then((snaps) => { if (sid === id) set(snaps.reduce(mergeSnapshot, state)); }, () => undefined);
  }
}
/** The chat `id` left the screen: drop its runs and stop polling, unless another chat already took the store. */
export function swarmClose(id: string) { if (sid === id) swarmOpen(null, false); }
// Back in the foreground: re-read the open chat's runs once (the poll skipped them while in the background).
AppState.addEventListener("change", (st) => { if (st === "active" && sid !== null) swarmRefresh(); });
/** A chat event (non-swarm events are ignored). True when it was a swarm event (callers may skip their own filters). */
export function swarmTap(id: string | null, e: { type: string; raw: unknown }): boolean {
  if (!isSwarmEventType(e.type)) return false;
  if (!id) return true;
  lastEvent = Date.now();
  // The stream of the chat on screen wins (a new chat after another one was open).
  if (sid !== id) swarmOpen(id, false);
  const before = state;
  set(applySwarmEvent(state, e.type, e.raw));
  for (const r of Object.keys(state.runs)) if (!before.runs[r] && REAL.test(r)) refreshRun(r, 1200);
  return true;
}
/** A turn ended: final costs, results, the board. Read again a moment later too (S11): a helper that finished right as
 * the follow-up did was read as still working at the turn's end, and with the run then over the 5 s poll had stopped, so
 * the tray kept that helper "Working". */
export const SWARM_REREADS_MS = [400, 3000, 10_000] as const;
export function swarmRefresh() { for (const r of Object.keys(state.runs)) if (REAL.test(r)) for (const ms of SWARM_REREADS_MS) refreshRun(r, ms); }
function refreshRun(runId: string, ms: number) {
  const at = sid;
  setTimeout(() => { void hermes.swarm.run(runId).then((s) => { if (sid === at && s?.run) set(mergeSnapshot(state, s)); }, () => undefined); }, ms);
}
export const useSwarmState = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state, () => state);

// Helper approvals the chat already shows as live cards (they came on the open turn's stream). The run snapshot lists
// every open helper ask; RunQuestions shows only the ones not in this set, so an ask raised after the root turn ended
// still gets a card (docs/SWARM.md §8 "Helper approval cards"), and a live one is never shown twice.
const liveByTurn = new Map<string, string>();   // turn id -> its approval request ids, joined
let liveIds: ReadonlySet<string> = new Set();
const liveSubs = new Set<() => void>();
function publishLive() {
  liveIds = new Set([...liveByTurn.values()].flatMap((v) => (v ? v.split("\n") : [])));
  for (const f of liveSubs) f();
}
/** A turn's live approval cards (request ids); [] when it has none or unmounts. */
export function noteLiveApprovals(turnId: string, requestIds: string[]) {
  const v = requestIds.join("\n");
  if ((liveByTurn.get(turnId) ?? "") === v) return;
  if (v) liveByTurn.set(turnId, v); else liveByTurn.delete(turnId);
  publishLive();
}
export const useLiveApprovals = () => useSyncExternalStore((f) => { liveSubs.add(f); return () => { liveSubs.delete(f); }; }, () => liveIds, () => liveIds);
