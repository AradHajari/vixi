// Cross-device live state, pure pieces shared by the web UI and the phone (multidevice md-sync):
//   - `EventSeqTracker`: control stamps every account event with a per-user `seq` (Redis INCR); a jump means frames were
//     lost (pub/sub is fire-and-forget), so the client resyncs as after a reconnect.
//   - `userSessions`: the chats a person owns (no internal helper chats, no agent run chats: docs/AGENTS.md).
//   - `OpenAsks`: the open helper asks per chat (`swarm.ask` / `swarm.ask.done` + GET asks reseeds).
//   - `needsYou`: the one "needs you" list, so the sidebar mark, the tab attention and the phone badge count the same.
import { isInternalSessionTitle } from "@hermes/protocol";

/* ---------------- account event seq ---------------- */

/**
 * Watches the `seq` of account events on one socket. Frames from two control replicas can cross on the way, so a jump
 * is only a loss when the missing numbers have not arrived within `graceMs`; then `onGap` runs once. Frames without a
 * seq (older control, the edge's own `device.presence`) are ignored. `reset()` on every new socket: the reconnect
 * resync already covers what was lost while it was down.
 */
export class EventSeqTracker {
  private last: number | null = null;
  private missing = new Set<number>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private onGap: (info: { missing: number }) => void, private graceMs = 1500, private maxMissing = 64) {}

  reset(): void {
    this.last = null;
    this.missing.clear();
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }

  /** Feeds one frame's `seq` (anything that is not a positive integer is ignored). */
  note(seq: unknown): void {
    if (typeof seq !== "number" || !Number.isInteger(seq) || seq <= 0) return;
    const last = this.last;
    if (last === null) { this.last = seq; return; }
    if (seq <= last) {
      if (this.missing.delete(seq) && !this.missing.size) this.clearTimer();
      // The counter went far back (its Redis key was reset): start over from here.
      else if (last - seq > 10_000) this.reset(), (this.last = seq);
      return;
    }
    const gap = seq - last - 1;
    this.last = seq;
    if (gap <= 0) return;
    if (gap + this.missing.size > this.maxMissing) { this.fire(gap + this.missing.size); return; }
    for (let s = last + 1; s < seq; s++) this.missing.add(s);
    if (!this.timer) this.timer = setTimeout(() => { this.timer = null; if (this.missing.size) this.fire(this.missing.size); }, this.graceMs);
  }

  /** Numbers still awaited (tests). */
  get pending(): number { return this.missing.size; }

  private clearTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }
  private fire(missing: number) {
    this.missing.clear();
    this.clearTimer();
    try { this.onGap({ missing }); } catch { /* a listener's bug must not break the socket */ }
  }
}

/* ---------------- chat lists ---------------- */

export interface OwnedSessionLike { title?: string | null; background?: boolean }

/**
 * The chats a user owns: internal subagent / swarm-child sessions (QA-022) are never listed or searched, and neither are
 * the run chats of the person's agents (`background`, docs/AGENTS.md): those open from Agents and Tasks.
 */
export const userSessions = <S extends OwnedSessionLike>(list: S[]): S[] => {
  const out = list.filter((s) => !isInternalSessionTitle(s.title) && !s.background);
  return out.length === list.length ? list : out;
};

/* ---------------- open helper asks ---------------- */

/** Open helper asks per chat: session id -> request ids. */
export type AsksBySession = ReadonlyMap<string, ReadonlySet<string>>;
export interface OpenAskLike { request_id: string; session_id: string }

/**
 * The open helper asks (pure state; the caller wires `swarm.ask`, `swarm.ask.done` and GET asks). `map` is replaced on
 * every change (cheap identity check for renders). An ask settled on any device never comes back from a GET asks reply
 * that was already in flight.
 */
export class OpenAsks<A extends OpenAskLike = OpenAskLike> {
  map: AsksBySession = new Map();
  private asks = new Map<string, A>();
  private done = new Set<string>();

  /** The open asks of one chat. */
  asksOf(sid: string): A[] { return [...this.asks.values()].filter((a) => a.session_id === sid); }
  get size(): number { let n = 0; for (const s of this.map.values()) n += s.size; return n; }

  /** One `swarm.ask`; true when `map` changed. */
  add(sid: string, requestId: string, ask?: A): boolean {
    if (this.done.has(requestId)) return false;
    if (ask) this.asks.set(requestId, { ...ask, session_id: sid });
    const m = this.map;
    if (m.get(sid)?.has(requestId)) return false;
    const n = new Map(m); n.set(sid, new Set([...(m.get(sid) ?? []), requestId])); this.map = n;
    return true;
  }

  /** One `swarm.ask.done` (answered here, on another device, or by the timer); true when `map` changed. */
  settle(sid: string, requestId: string): boolean {
    this.done.add(requestId);
    if (this.done.size > 500) this.done.delete(this.done.values().next().value as string);
    this.asks.delete(requestId);
    const m = this.map;
    if (!m.get(sid)?.has(requestId)) return false;
    const n = new Map(m); const set = new Set(m.get(sid)); set.delete(requestId);
    if (set.size) n.set(sid, set); else n.delete(sid);
    this.map = n;
    return true;
  }

  /** A GET asks answer replaces everything (minus asks settled meanwhile); returns the open ones. */
  seed(asks: readonly A[]): A[] {
    const open = asks.filter((a) => !this.done.has(a.request_id));
    const n = new Map<string, Set<string>>();
    for (const a of open) n.set(a.session_id, new Set([...(n.get(a.session_id) ?? []), a.request_id]));
    this.asks = new Map(open.map((a) => [a.request_id, a]));
    this.map = n;
    return open;
  }
}

/* ---------------- needs you ---------------- */

export interface NeedsYouInput {
  /** The chat list (already filtered with `userSessions`); a row waiting for an approval needs the person. */
  sessions?: ReadonlyArray<{ id: string; run_state?: string | null }>;
  /** Open helper asks per chat (`OpenAsks.map`). */
  asks?: AsksBySession | ReadonlySet<string>;
  /** `GET /v1/needs-you` items (agent and automation runs waiting on the person). */
  needsYouRuns?: ReadonlyArray<{ runId?: string; id?: string; sessionId?: string | null }>;
  /** Payments waiting on the person (approve or finish 3-D Secure). */
  payments?: ReadonlyArray<{ id: string }>;
  /** Computer (node) approvals waiting on this person. */
  nodeApprovals?: ReadonlyArray<{ id: string }>;
  /** This phone's own hands approvals. */
  phoneApprovals?: ReadonlyArray<{ callId: string }>;
  /** Pending credential requests. */
  credentialRequests?: ReadonlyArray<{ id: string; status?: string }>;
  /** Connections that need attention (reconnect). */
  connections?: ReadonlyArray<{ id?: string; state?: string }>;
}

export type NeedsYouKind = "chat" | "run" | "payment" | "node_approval" | "phone_approval" | "credential" | "connection";
export interface NeedsYouState {
  /** Chats that need the person (a waiting approval or an open helper ask): the sidebar mark. */
  chats: ReadonlySet<string>;
  /** Everything, one entry per thing to answer (a run with a chat that is already in `chats` is not counted twice). */
  items: ReadonlyArray<{ kind: NeedsYouKind; id: string }>;
  count: number;
}

/** The one "needs you" list: same input, same count on every device. Pure. */
export function needsYou(i: NeedsYouInput): NeedsYouState {
  const chats = new Set<string>();
  for (const s of i.sessions ?? []) if (s.run_state === "waiting_for_approval") chats.add(s.id);
  const asks = i.asks;
  if (asks instanceof Map) { for (const [sid, ids] of asks) if (ids.size) chats.add(sid); }
  else if (asks) for (const sid of asks as ReadonlySet<string>) chats.add(sid);
  const items: Array<{ kind: NeedsYouKind; id: string }> = [...chats].map((id) => ({ kind: "chat" as const, id }));
  for (const r of i.needsYouRuns ?? []) {
    if (r.sessionId && chats.has(r.sessionId)) continue;
    items.push({ kind: "run", id: String(r.runId ?? r.id ?? r.sessionId ?? items.length) });
  }
  for (const p of i.payments ?? []) items.push({ kind: "payment", id: p.id });
  for (const a of i.nodeApprovals ?? []) items.push({ kind: "node_approval", id: a.id });
  for (const a of i.phoneApprovals ?? []) items.push({ kind: "phone_approval", id: a.callId });
  for (const c of i.credentialRequests ?? []) if (!c.status || c.status === "pending") items.push({ kind: "credential", id: c.id });
  for (const c of i.connections ?? []) if (c.state === "needs_attention") items.push({ kind: "connection", id: String(c.id ?? items.length) });
  return { chats, items, count: items.length };
}
