// The toast that goes with a helper's ask (the server's `swarm.notice` "<helper> is waiting for your approval." comes right
// after its `approval.request`): it is news, not an error, and it leaves as soon as that ask is answered on any screen.
import type { SwarmNotice, SwarmState } from "@hermes/client";

/** How close (ms) a notice follows the ask it is about. */
export const ASK_NOTICE_MS = 10_000;

/**
 * The open ask a fresh notice is about: the newest approval of the notice's run that is still open and that this device
 * saw within ASK_NOTICE_MS (the notice is handled as it arrives). Null: the notice is about something else (budget,
 * resume, a session watch).
 */
export function noticeAsk(state: SwarmState, n: SwarmNotice, now = Date.now()): string | null {
  if (!n.runId) return null;
  const run = state.runs[n.runId];
  if (!run?.approvals.length) return null;
  let best: { id: string; at: number } | null = null;
  for (const a of run.approvals) {
    const at = a.seenAt ?? a.at ?? null;
    if (at === null || now - at > ASK_NOTICE_MS) continue;
    if (!best || at >= best.at) best = { id: a.request_id, at };
  }
  return best?.id ?? null;
}

/** Whether that ask is still open in this chat (an answer here or elsewhere, or its expiry, takes it off the run). */
export function askOpen(state: SwarmState, runId: string, requestId: string): boolean {
  return !!state.runs[runId]?.approvals.some((a) => a.request_id === requestId);
}
