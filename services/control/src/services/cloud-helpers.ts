// Fair cloud helper leases (docs/handoffs/multi-device.md §3): a cloud primary asks for a slot before it starts a swarm
// member (helper loop) in its container. Computers use their own hardware and never count.
//
// One state per environment in Redis (`<prefix>:helpers:v1`, JSON), updated under WATCH/MULTI. Rules:
// - global cap CLOUD_HELPERS_MAX, per-user cap from the plan (CLOUD_HELPERS_PER_USER: free 3, plus 4, pro 8, org 10);
// - free slots go one at a time to the waiting user who holds the fewest (max-min fair share), paid users first on a
//   tie, then the user whose oldest waiter has waited longest, then user id; inside a user, FIFO (oldest waiter first);
// - nothing is revoked: a user above their fair share keeps their leases until they end;
// - a lease expires 90 s after its last lease/renew; a waiter is forgotten 90 s after its last lease/renew poll.
import type { Redis } from "ioredis";

export const HELPER_TTL_MS = 90_000;
/** Rough wait per queue position (helper turns run tens of seconds to minutes); only for the client's "about N s". */
export const ETA_PER_POSITION_S = 30;

export interface HelperLease { user: string; member: string; run: string; paid: boolean; exp: number; at: number }
export interface HelperWaiter { user: string; member: string; run: string; paid: boolean; cap: number; since: number; seen: number }
export interface HelperState { leases: Record<string, HelperLease>; waiters: Record<string, HelperWaiter> }
export const emptyState = (): HelperState => ({ leases: {}, waiters: {} });

export interface LeaseReq { user: string; member: string; run: string; paid: boolean; cap: number; globalMax: number; now: number }
export type LeaseResult = { granted: true; ttl_s: number } | { granted: false; position: number; eta_s: number; reason: "user_cap" | "global" };

const key = (user: string, member: string) => `${user}\u0000${member}`;

export function prune(s: HelperState, now: number): HelperState {
  const leases = Object.fromEntries(Object.entries(s.leases).filter(([, l]) => l.exp > now));
  const waiters = Object.fromEntries(Object.entries(s.waiters).filter(([k, w]) => w.seen + HELPER_TTL_MS > now && !leases[k]));
  return { leases, waiters };
}

/**
 * The order in which waiters get the next free slots (max-min fair). Waiters of a user at their cap are left out
 * (`blocked`). The first `globalMax - used` entries of `order` may start now.
 */
export function admissionOrder(s: HelperState): { order: string[]; blocked: Set<string> } {
  const held = new Map<string, number>();
  for (const l of Object.values(s.leases)) held.set(l.user, (held.get(l.user) ?? 0) + 1);
  const queues = new Map<string, Array<[string, HelperWaiter]>>();
  for (const [k, w] of Object.entries(s.waiters)) (queues.get(w.user) ?? queues.set(w.user, []).get(w.user)!).push([k, w]);
  for (const q of queues.values()) q.sort((a, b) => a[1].since - b[1].since || (a[1].member < b[1].member ? -1 : 1));
  const order: string[] = [];
  const blocked = new Set<string>();
  const count = new Map(held);
  for (;;) {
    let pick: string | null = null;
    for (const [u, q] of queues) {
      if (!q.length) continue;
      const cap = Math.max(...q.map(([, w]) => w.cap));
      if ((count.get(u) ?? 0) >= cap) { for (const [k] of q) blocked.add(k); q.length = 0; continue; }
      if (pick === null) { pick = u; continue; }
      const a = queues.get(u)![0]![1], b = queues.get(pick)![0]![1];
      const ca = count.get(u) ?? 0, cb = count.get(pick) ?? 0;
      const better = ca !== cb ? ca < cb : a.paid !== b.paid ? a.paid : a.since !== b.since ? a.since < b.since : u < pick;
      if (better) pick = u;
    }
    if (pick === null) break;
    const [k] = queues.get(pick)!.shift()!;
    order.push(k);
    count.set(pick, (count.get(pick) ?? 0) + 1);
  }
  return { order, blocked };
}

/** One lease request: pure state transition. */
export function lease(s0: HelperState, r: LeaseReq): { state: HelperState; out: LeaseResult } {
  const s = prune(s0, r.now);
  const k = key(r.user, r.member);
  const ttl_s = HELPER_TTL_MS / 1000;
  if (s.leases[k]) {
    s.leases[k] = { ...s.leases[k]!, exp: r.now + HELPER_TTL_MS };
    return { state: s, out: { granted: true, ttl_s } };
  }
  const prev = s.waiters[k];
  s.waiters[k] = { user: r.user, member: r.member, run: r.run, paid: r.paid, cap: r.cap, since: prev?.since ?? r.now, seen: r.now };
  // The caller's own cap applies to all its waiters (a plan change takes effect at the next poll).
  for (const w of Object.values(s.waiters)) if (w.user === r.user) { w.cap = r.cap; w.paid = r.paid; }
  const { order, blocked } = admissionOrder(s);
  const free = Math.max(0, r.globalMax - Object.keys(s.leases).length);
  const idx = order.indexOf(k);
  if (idx >= 0 && idx < free) {
    delete s.waiters[k];
    s.leases[k] = { user: r.user, member: r.member, run: r.run, paid: r.paid, exp: r.now + HELPER_TTL_MS, at: r.now };
    return { state: s, out: { granted: true, ttl_s } };
  }
  if (blocked.has(k)) {
    const mine = Object.entries(s.waiters).filter(([, w]) => w.user === r.user).sort((a, b) => a[1].since - b[1].since || (a[1].member < b[1].member ? -1 : 1));
    const position = mine.findIndex(([kk]) => kk === k) + 1;
    return { state: s, out: { granted: false, position, eta_s: position * ETA_PER_POSITION_S, reason: "user_cap" } };
  }
  const position = Math.max(1, idx - free + 1);
  return { state: s, out: { granted: false, position, eta_s: position * ETA_PER_POSITION_S, reason: "global" } };
}

export function renew(s0: HelperState, user: string, members: string[], now: number): { state: HelperState; out: { renewed: string[]; lost: string[] } } {
  const s = prune(s0, now);
  const renewed: string[] = [], lost: string[] = [];
  for (const m of members) {
    const k = key(user, m);
    if (s.leases[k]) { s.leases[k]!.exp = now + HELPER_TTL_MS; renewed.push(m); }
    else { if (s.waiters[k]) s.waiters[k]!.seen = now; lost.push(m); }
  }
  return { state: s, out: { renewed, lost } };
}

export function release(s0: HelperState, user: string, member: string, now: number): { state: HelperState; out: { released: boolean } } {
  const s = prune(s0, now);
  const k = key(user, member);
  const released = !!s.leases[k];
  delete s.leases[k];
  delete s.waiters[k];
  return { state: s, out: { released } };
}

export function stats(s0: HelperState, now: number) {
  const s = prune(s0, now);
  return { used: Object.keys(s.leases).length, waiting: Object.keys(s.waiters).length };
}

// ---- store ----

export interface HelperStore {
  /** Read-modify-write, atomic against other writers. */
  update<T>(fn: (s: HelperState) => { state: HelperState; out: T }): Promise<T>;
  read(prefix?: string): Promise<HelperState>;
}

export class MemoryHelperStore implements HelperStore {
  constructor(public state: HelperState = emptyState()) {}
  async update<T>(fn: (s: HelperState) => { state: HelperState; out: T }) {
    const r = fn(structuredClone(this.state));
    this.state = r.state;
    return r.out;
  }
  async read() { return structuredClone(this.state); }
}

export const helpersKey = (prefix: string) => `${prefix}:helpers:v1`;

export class RedisHelperStore implements HelperStore {
  constructor(private redis: Redis, private prefix: string) {}
  private parse(raw: string | null): HelperState {
    if (!raw) return emptyState();
    try { const s = JSON.parse(raw) as HelperState; return { leases: s.leases ?? {}, waiters: s.waiters ?? {} }; } catch { return emptyState(); }
  }
  async read(prefix = this.prefix) { return this.parse(await this.redis.get(helpersKey(prefix))); }
  private conn: Redis | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  async update<T>(fn: (s: HelperState) => { state: HelperState; out: T }): Promise<T> {
    // WATCH is per connection: one dedicated connection, used by one update at a time in this process; other control
    // processes are fenced by WATCH/MULTI.
    const run = this.lock.then(() => this.tx(fn));
    this.lock = run.catch(() => undefined);
    return run;
  }
  private async tx<T>(fn: (s: HelperState) => { state: HelperState; out: T }): Promise<T> {
    const k = helpersKey(this.prefix);
    const conn = (this.conn ??= this.redis.duplicate());
    for (let i = 0; i < 20; i++) {
      await conn.watch(k);
      let r: { state: HelperState; out: T };
      try { r = fn(this.parse(await conn.get(k))); } catch (err) { await conn.unwatch(); throw err; }
      const res = await conn.multi().set(k, JSON.stringify(r.state), "PX", 24 * 3600_000).exec();
      if (res) return r.out;
    }
    throw new Error("helper lease state contended");
  }
  close() { this.conn?.disconnect(); this.conn = null; }
}
