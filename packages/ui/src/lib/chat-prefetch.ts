// Chat open prefetch (sf2-perf, 2026-11-27): a chat row the pointer rests on (or presses) starts reading that chat's
// history, so the open that follows finds it on its way or done. On prod a first open waited ~350-500 ms for the CORS
// preflight plus the read itself; a hover gives that head start for free. One read per chat, kept only briefly: an open
// later than FRESH_MS reads again (the chat may have moved on).
export const PREFETCH_FRESH_MS = 4000;
/** How long the pointer rests on a row before its read starts (moving down the list must not read every row). */
export const PREFETCH_HOVER_MS = 120;

export interface Prefetcher<T> {
  /** Start reading `id` unless a fresh read is already on its way. */
  start(id: string): void;
  /** The fresh read for `id`, handed over once (null: none, or too old). */
  take(id: string): Promise<T> | null;
  /** Forget `id`'s read (the chat changed since: a run started or ended there). */
  drop(id: string): void;
}

export function prefetcher<T>(read: (id: string) => Promise<T>, now: () => number = Date.now, freshMs = PREFETCH_FRESH_MS): Prefetcher<T> {
  const reads = new Map<string, { at: number; p: Promise<T> }>();
  const fresh = (id: string) => { const r = reads.get(id); if (r && now() - r.at < freshMs) return r; reads.delete(id); return null; };
  return {
    start(id) {
      if (fresh(id)) return;
      const p = read(id);
      p.catch(() => { if (reads.get(id)?.p === p) reads.delete(id); });   // a failed read is not handed over
      reads.set(id, { at: now(), p });
      if (reads.size > 8) reads.delete(reads.keys().next().value!);
    },
    take(id) {
      const r = fresh(id);
      reads.delete(id);
      return r ? r.p : null;
    },
    drop(id) { reads.delete(id); },
  };
}
