// The last transcript each chat showed, in memory (QA #16). While Vixi is asleep or waking, the instance cannot answer
// for a chat's history (the edge holds or refuses the read), so an open chat would show only the message you just sent.
// The rows shown last time stay on screen instead, and the live read replaces them once the instance answers.
// Keyed by user and chat, never persisted, at most MAX chats (oldest dropped first).

const MAX = 24;
const cache = new Map<string, readonly unknown[]>();

export const transcriptKey = (userId: string, sessionId: string) => `${userId}\u0000${sessionId}`;

export function rememberTranscript<T>(key: string, rows: readonly T[]): void {
  cache.delete(key);
  cache.set(key, rows);
  while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
}

export function cachedTranscript<T>(key: string): readonly T[] | null {
  return (cache.get(key) as readonly T[] | undefined) ?? null;
}

export function forgetTranscript(key: string): void { cache.delete(key); }

/**
 * What an open chat shows after a history read. `ok`: the rows read (remembered for next time). Failed: the remembered
 * rows when there are some (`keep`: the view keeps them, no error), else the error state.
 */
export function afterHistoryRead<T>(key: string, read: { ok: true; rows: readonly T[] } | { ok: false }): { rows: readonly T[]; from: "live" | "cache" } | null {
  if (read.ok) { rememberTranscript(key, read.rows); return { rows: read.rows, from: "live" }; }
  const prior = cachedTranscript<T>(key);
  return prior ? { rows: prior, from: "cache" } : null;
}
