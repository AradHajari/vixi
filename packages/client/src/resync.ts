// What a client reloads after its account socket reopened (sleep, a deploy, a network change): events pushed while it
// was down are lost, so the list, the open chat and the devices are read again. Pure pieces shared by the web UI and the
// Expo app; the socket side is `client.connect({ onReconnect })`.
import type { HermesClient, Session, SessionActivity, SessionState } from "./index";
import { HermesApiError, applySessionActivity, isRunActive } from "./index";

export type ResyncAction = "follow" | "reload" | "none";

/**
 * What to do with the open chat once `/state` answered after a reconnect.
 * - a run is active and this client is not already following one: follow it (it started, or kept going, elsewhere);
 * - nothing runs, but the journal moved past what this client saw, or its row still says "running": a run finished
 *   while the socket was down, so reload the stored messages;
 * - else nothing.
 */
export function resyncAction(state: Pick<SessionState, "activeRunId" | "lastSeq"> | null | undefined, known: { following: boolean; lastSeq?: number | null; rowActive?: boolean }): ResyncAction {
  if (known.following) return "none"; // a followed journal resumes by itself from its last seq
  if (!state) return known.rowActive ? "reload" : "none";
  if (state.activeRunId) return "follow";
  if (known.rowActive) return "reload";
  if (typeof known.lastSeq !== "number") return "reload"; // unknown cursor: a quiet reload is cheap, a stale chat is not
  return state.lastSeq > known.lastSeq ? "reload" : "none";
}

/**
 * A fetched chat list with the `session.activity` frames that arrived while it was being fetched applied on top, oldest
 * first: the fetch was answered from a snapshot older than those frames, so its run state must not win over them.
 */
export function mergeSessionList(fetched: Session[], framesSince: readonly SessionActivity[], now = Date.now()): Session[] {
  return framesSince.reduce((list, a) => applySessionActivity(list, a, now), fetched);
}

const sleepFor = (ms: number, signal?: AbortSignal) => new Promise<void>((r) => {
  if (signal?.aborted) return r();
  const done = () => { clearTimeout(t); signal?.removeEventListener("abort", done); r(); };
  const t = setTimeout(done, ms);
  signal?.addEventListener("abort", done);
});

/**
 * `/state` of a chat, tried again with backoff (0.5 s doubling to 8 s) while `keepTrying()` says so (the chat's row still
 * shows a run). null = an instance without the route (404/405), or it kept failing until `keepTrying` gave up.
 */
export async function sessionStateWithRetry(
  client: Pick<HermesClient, "sessionState">, sessionId: string,
  o: { keepTrying: () => boolean; signal?: AbortSignal; sleep?: (ms: number) => Promise<void>; maxMs?: number } ,
): Promise<SessionState | null> {
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    let waking = false;
    try { return await client.sessionState(sessionId); } catch (e) {
      if (e instanceof HermesApiError && [401, 403, 404, 405].includes(e.status)) return null;
      // "Vixi is not up yet" (its on-device runner is reconnecting after a restart): keep asking for up to 2 min, even
      // when the row no longer says a run is going, honouring the server's Retry-After.
      waking = e instanceof HermesApiError && e.code === "instance_unavailable" && Date.now() - t0 < 120_000;
    }
    const go = () => !o.signal?.aborted && (waking || o.keepTrying());
    if (!go()) return null;
    const wait = Math.min(o.maxMs ?? 8_000, 500 * 2 ** Math.min(i, 8));
    await (o.sleep ? o.sleep(wait) : sleepFor(wait, o.signal));
    if (!go()) return null;
  }
}

/** True for a row whose run is going as far as the list knows. */
export const rowRunActive = (row: Pick<Session, "run_state"> | null | undefined): boolean => isRunActive(row?.run_state);
