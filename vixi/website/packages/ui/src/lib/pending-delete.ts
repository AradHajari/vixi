/**
 * Deferred deletes with Undo (Mail/Notes style): `schedule` hides a row now and commits the delete after `delayMs`
 * unless `cancel` (Undo) runs first. `flush` commits everything at once (page hide / leaving the page).
 * Each id commits at most once; `onChange` reports the ids still hidden (pending or in flight).
 */
export interface PendingDeletes {
  /** Start (or restart) the timer for this id. */
  schedule(id: string): void;
  /** Undo: true when the id was still waiting (nothing was sent). */
  cancel(id: string): boolean;
  /** Commit every waiting id now. `keepalive` lets the request outlive a closing tab. */
  flush(keepalive?: boolean): void;
  /** Waiting or in flight. */
  has(id: string): boolean;
}

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void };

export function createPendingDeletes(o: {
  delayMs: number;
  commit: (id: string, keepalive: boolean) => Promise<unknown>;
  onError: (id: string, e: unknown) => void;
  onChange: (ids: ReadonlySet<string>) => void;
  timers?: Timers;
}): PendingDeletes {
  const timers: Timers = o.timers ?? {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
  const waiting = new Map<string, unknown>(); // id -> timer handle
  const inFlight = new Set<string>();
  const emit = () => o.onChange(new Set([...waiting.keys(), ...inFlight]));

  const commit = (id: string, keepalive: boolean) => {
    const h = waiting.get(id);
    if (h === undefined) return;
    timers.clear(h);
    waiting.delete(id);
    inFlight.add(id);
    emit();
    let p: Promise<unknown>;
    try { p = Promise.resolve(o.commit(id, keepalive)); } catch (e) { p = Promise.reject(e); }
    p.then(
      () => { inFlight.delete(id); emit(); },
      (e) => { inFlight.delete(id); emit(); o.onError(id, e); },
    );
  };

  return {
    schedule(id) {
      if (inFlight.has(id)) return;
      const prev = waiting.get(id);
      if (prev !== undefined) timers.clear(prev);
      waiting.set(id, timers.set(() => commit(id, false), o.delayMs));
      emit();
    },
    cancel(id) {
      const h = waiting.get(id);
      if (h === undefined) return false;
      timers.clear(h);
      waiting.delete(id);
      emit();
      return true;
    },
    flush(keepalive = false) {
      for (const id of [...waiting.keys()]) commit(id, keepalive);
    },
    has(id) {
      return waiting.has(id) || inFlight.has(id);
    },
  };
}
