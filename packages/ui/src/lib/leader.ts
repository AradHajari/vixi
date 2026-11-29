// One window does the shared background work (polling the computer's bridge); the others listen. Web Locks are shared by every
// same-origin window (the desktop app's chat windows, browser tabs): the lock holder is the leader, and when it closes the lock
// passes to the next window. Without Web Locks every window is its own leader (no sharing, never a stall).

type Locks = { request(name: string, opts: { signal?: AbortSignal }, cb: () => Promise<void>): Promise<unknown> };
const locks = (): Locks | null => (globalThis as { navigator?: { locks?: Locks } }).navigator?.locks ?? null;

/** Runs `work(signal)` while this window is the leader of `name`; `signal` aborts when `stop` is called. Returns `stop`. */
export function whileLeader(name: string, work: (signal: AbortSignal) => Promise<void>): () => void {
  const ctl = new AbortController();
  const l = locks();
  if (!l) { void work(ctl.signal); return () => ctl.abort(); }
  void l.request(name, { signal: ctl.signal }, async () => { if (!ctl.signal.aborted) await work(ctl.signal); }).catch(() => undefined);
  return () => ctl.abort();
}

/** A small typed pipe between windows (BroadcastChannel); a no-op where it does not exist. */
export function windowChannel<T>(name: string, onMessage: (m: T) => void): { post(m: T): void; close(): void } {
  const BC = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
  if (!BC) return { post: () => undefined, close: () => undefined };
  const ch = new BC(name);
  ch.onmessage = (e) => onMessage(e.data as T);
  return { post: (m) => ch.postMessage(m), close: () => ch.close() };
}
