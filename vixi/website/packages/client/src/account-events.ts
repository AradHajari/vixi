// Typed account events of the realtime socket (`{ch:"events", kind, body}` on `/v1/connect`, docs/SWARM.md §14.2).
// `client.connect()` feeds every events frame here as well as to its `onFrame` handler, so a screen subscribes to one
// kind with a zod-checked body instead of switching on raw frames:
//
//   const off = client.events.on("swarm.ask", (b) => asks.add(b.sessionId, b.ask));
//   const offOpen = client.events.onSocket("open", ({ reconnect }) => { if (reconnect) void reseedAsks(); });
//
// `open` with `reconnect: true` also fires (without a new socket) when frames were lost on an open socket: control
// numbers every account event (`seq`, per user) and `connect()` sees the jump. On a reconnect it fires once the edge
// says the socket is subscribed (`{ch:"events", kind:"subscribed"}`), or 1.5 s after open with an older edge.
//
// Bodies that fail their schema are dropped (never handed on half-typed). A throwing listener never reaches the socket or
// the other listeners.
import { ACCOUNT_EVENT_BODIES, parseAccountEvent, type AccountEventBodies } from "@hermes/protocol";

/** Account event kinds with a shared schema (`ACCOUNT_EVENT_BODIES`): the ones `client.events.on` can type. */
export type TypedAccountEventKind = keyof AccountEventBodies;
export type AccountEventListener<K extends TypedAccountEventKind> = (body: AccountEventBodies[K]) => void;

/**
 * Socket signals.
 * - `open`: the account socket (re)opened; `reconnect` is false on the first open of a `connect()` and true after a drop
 *   (events sent while it was down are lost: re-seed, e.g. `client.swarm.asks()`); `downMs` = how long it was away (0 on
 *   the first open).
 * - `closed`: an open socket went down. `final: false` = an ordinary drop: it reconnects by itself (poll as a fallback
 *   meanwhile). `final: true` = it will not come back: `connect()`'s `close()` was called, or the loop stopped for good
 *   (signed out, no tokens). A loop that stops for good after a drop sends a second `closed` with `final: true` (no `open`
 *   in between): stop any fallback polling then, never start it.
 * - `instance`: a `{ch:"presence", kind:"instance"}` frame said the instance's `status` (`running`, `asleep`, `waking`,
 *   ...; InstanceStatus). Every frame is signalled (a socket's first frame repeats the current status).
 */
export interface AccountSocketSignals {
  open: { reconnect: boolean; downMs: number };
  closed: { final: boolean };
  instance: { status: string };
}

const hasSchema = (kind: string): kind is TypedAccountEventKind => Object.prototype.hasOwnProperty.call(ACCOUNT_EVENT_BODIES, kind);

export class AccountEvents {
  private byKind = new Map<string, Set<(body: never) => void>>();
  private bySignal = new Map<keyof AccountSocketSignals, Set<(info: never) => void>>();
  private openSockets = 0;
  private lastInstance: string | null = null;

  /** Whether an account socket is open right now (a screen mounting after `open` reads this instead of waiting). */
  get connected(): boolean { return this.openSockets > 0; }

  /** The instance status of the latest `instance` signal (null before any, and after the last socket closed for good). */
  get instanceStatus(): string | null { return this.lastInstance; }

  /** Calls `cb` with the parsed body of every `kind` event. Returns the unsubscribe function. */
  on<K extends TypedAccountEventKind>(kind: K, cb: AccountEventListener<K>): () => void {
    return add(this.byKind, kind, cb);
  }

  /** Calls `cb` on every socket `open` / `closed` / `instance` (see AccountSocketSignals). Returns the unsubscribe function. */
  onSocket<S extends keyof AccountSocketSignals>(signal: S, cb: (info: AccountSocketSignals[S]) => void): () => void {
    return add(this.bySignal, signal, cb);
  }

  /**
   * Hands one events frame to the listeners of its kind; the body is parsed once, only when someone listens. Returns
   * whether it was delivered (false: nobody listens, the kind has no shared schema, or the body did not match it).
   */
  dispatch(kind: string, body: unknown): boolean {
    const set = this.byKind.get(kind);
    if (!set?.size || !hasSchema(kind)) return false;
    const parsed = parseAccountEvent(kind, body);
    if (parsed === null) return false;
    fanOut(set, parsed);
    return true;
  }

  /** Called by `connect()` when a socket opened. */
  socketOpened(info: AccountSocketSignals["open"]): void {
    this.openSockets++;
    const set = this.bySignal.get("open");
    if (set) fanOut(set, info);
  }

  /**
   * Called by `connect()` when account events were lost on an open socket (a jump in the events' `seq`): the `open`
   * listeners get `{reconnect: true, downMs: 0}` so they re-seed as after a reconnect. The socket count is unchanged.
   */
  resync(): void {
    if (this.openSockets <= 0) return;
    const set = this.bySignal.get("open");
    if (set) fanOut(set, { reconnect: true, downMs: 0 });
  }

  /**
   * Called by `connect()` when an open socket dropped or was closed. `wasOpen: false` = only the follow-up `final: true` of
   * a socket already reported down (`connected` is not counted down twice).
   */
  socketClosed(info: AccountSocketSignals["closed"], wasOpen = true): void {
    if (wasOpen) this.openSockets = Math.max(0, this.openSockets - 1);
    if (info.final && this.openSockets === 0) this.lastInstance = null;
    const set = this.bySignal.get("closed");
    if (set) fanOut(set, { final: info.final });
  }

  /** Called by `connect()` for every `{ch:"presence", kind:"instance"}` frame with a string `status`. */
  instanceUpdated(info: AccountSocketSignals["instance"]): void {
    this.lastInstance = info.status;
    const set = this.bySignal.get("instance");
    if (set) fanOut(set, { status: info.status });
  }

  /** Listeners of `kind` (all kinds and signals when left out); for tests and leak checks. */
  listenerCount(kind?: TypedAccountEventKind): number {
    if (kind) return this.byKind.get(kind)?.size ?? 0;
    let n = 0;
    for (const s of this.byKind.values()) n += s.size;
    for (const s of this.bySignal.values()) n += s.size;
    return n;
  }
}

function add<K>(map: Map<K, Set<(x: never) => void>>, key: K, cb: (x: never) => void): () => void {
  let set = map.get(key);
  if (!set) { set = new Set(); map.set(key, set); }
  set.add(cb);
  return () => {
    const s = map.get(key);
    if (!s) return;
    s.delete(cb);
    if (!s.size) map.delete(key);
  };
}

function fanOut(set: Set<(x: never) => void>, value: unknown): void {
  // A copy: a listener may unsubscribe itself (or another) while we iterate.
  for (const fn of [...set]) {
    try { (fn as (x: unknown) => void)(value); } catch { /* a listener's bug must not break the socket or the others */ }
  }
}
