// S11 (owner PDF p2): a chat's list row can keep saying "running" after the turn on this screen ended (a list read
// answered before the instance marked the run over, and no later frame came). The tree's root then kept "Vixi · Working
// on it" and the chat stayed busy. chat.tsx asks the instance (sessionState) on a short schedule; this decides what an
// answer means. It never follows a run by itself: a run still going may be one another device drives, or one you just
// stopped that is still cancelling. Only "no run there" changes anything (the row goes idle).

/** Delay before check n (0-based) of one stale stretch; null = stop checking (a later list read starts a new stretch). */
export function staleRowDelay(n: number): number | null {
  return n === 0 ? 3000 : n <= 3 ? 15_000 : null;
}

export type StaleRowAnswer = { activeRunId: string | null } | null | undefined;

/** What one answer means: no answer (offline, a blip) and a run still going both wait for the next check. */
export function staleRowVerdict(st: StaleRowAnswer): "idle" | "wait" {
  return st && !st.activeRunId ? "idle" : "wait";
}

/** Delays after a turn ended at which its helpers are read again (one may finish right as the follow-up does). */
export const HELPER_REREADS_MS = [0, 3000, 10_000] as const;
