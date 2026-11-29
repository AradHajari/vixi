"use client";
// The §14 wire for the helper UI (docs/SWARM.md §14.2-§14.3), over the relay's typed client APIs: `client.swarm.asks`
// (no-wake), `watchLoop`, `transcript(run, member, {after})`, and `client.events` (zod-checked account events fed by
// `connect()`, plus socket open signals for re-seeding).
import { useEffect, useSyncExternalStore } from "react";
import { type HermesClient, type SwarmAsk, type SwarmTranscriptReply } from "@hermes/client";

/**
 * Every open helper ask across the person's chats (cold open, reconnect, the sidebar badge). `null` = unknown (the
 * instance sleeps and was not woken, or the read failed): keep what you had instead of clearing it.
 */
export async function fetchAsks(client: HermesClient, signal?: AbortSignal): Promise<SwarmAsk[] | null> {
  try {
    const r = await client.swarm.asks(signal ? { signal } : undefined);
    if (signal?.aborted) return null;
    if (r.asleep) return null;
    return r.asks.filter((a) => a && typeof a.request_id === "string" && typeof a.session_id === "string");
  } catch {
    return null;
  }
}

/** Live text for one helper while its chat is open (§14.3): renews the watch until the returned stop function runs. */
export function keepWatching(client: HermesClient, runId: string, memberId: string): () => void {
  return client.swarm.watchLoop(runId, memberId);
}

/**
 * A helper's transcript (§14.3), only messages after `after` when the instance supports the cursor. `noWake`: a passive
 * re-read (§14.2): a sleeping instance answers `asleep` (isInstanceAsleep) instead of waking.
 */
export function transcriptAfter(client: HermesClient, runId: string, memberId: string, after?: string | null, opts?: { noWake?: boolean }): Promise<SwarmTranscriptReply> {
  const o = { ...(after ? { after } : {}), ...(opts?.noWake ? { noWake: true } : {}) };
  return client.swarm.transcript(runId, memberId, Object.keys(o).length ? o : undefined);
}

/** The page's sink for the account events of the person's chats (§14.2). */
export interface SwarmAccountSink {
  /** `swarm.event`: a swarm/subagent/approval stream event of chat `sessionId`. */
  event(sessionId: string, type: string, raw: unknown): void;
  ask(sessionId: string, ask: SwarmAsk): void;
  askDone(sessionId: string, body: { requestId: string; outcome: "allowed" | "denied" | "answered" | "expired"; choice?: string | null; via?: string | null }): void;
  /** The account socket (re)opened: events sent while it was down are lost, re-seed (GET asks, a snapshot). */
  reopened?(info: { reconnect: boolean; downMs: number }): void;
}

/** Subscribes the sink to `swarm.event` / `swarm.ask` / `swarm.ask.done` and the socket's `open` signal. */
export function useSwarmAccountFeed(client: HermesClient, sink: SwarmAccountSink): void {
  useEffect(() => {
    const ev = client.events;
    if (!ev) return;   // a client without the account feed (older builds, test fakes): the poll fallback covers it
    const offs = [
      ev.on("swarm.event", (b) => sink.event(b.sessionId, b.event.type, b.event)),
      ev.on("swarm.ask", (b) => sink.ask(b.sessionId, { ...(b.ask as unknown as SwarmAsk), session_id: b.sessionId })),
      ev.on("swarm.ask.done", (b) => sink.askDone(b.sessionId, { requestId: b.requestId, outcome: b.outcome, choice: b.choice ?? null, via: b.via ?? null })),
      ev.onSocket("open", (info) => sink.reopened?.(info)),
    ];
    return () => { for (const off of offs) off(); };
  }, [client, sink]);
}

/** Open helper asks per chat: session id → request ids. */
export type AsksBySession = ReadonlyMap<string, ReadonlySet<string>>;
const NO_ASKS: AsksBySession = new Map();

/**
 * The person's open helper asks, one per client (every page's sidebar and the chat page share it): GET asks (no-wake)
 * on start, on every socket open and when a chat starts running or waits; `swarm.ask` / `swarm.ask.done` in between.
 * Subscribed only while some screen uses it.
 */
/** After beforeunload / pagehide, a page that is still here (or back from the back/forward cache) reads its asks again. */
export const REARM_MS = 1500;

class HelperAsks {
  map: AsksBySession = NO_ASKS;
  /** The open asks themselves, by request id (a chat opened later gets its cards from here at once). */
  private asks = new Map<string, SwarmAsk>();
  /** Asks settled since start: a GET asks reply that was already in flight never brings them back. */
  private done = new Set<string>();
  private subs = new Set<() => void>();
  private seeds = new Set<(asks: SwarmAsk[]) => void>();
  private offs: Array<() => void> = [];
  private states = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private again = false;
  /** The read in flight: aborted quietly when nobody listens any more or the page goes away (S12 F5: WebKit reported a
   *  read the navigation cancelled as "…/swarm/asks due to access control checks"). */
  private ctl: AbortController | null = null;
  // pagehide, and beforeunload: WebKit cancels a cross-origin read in flight before pagehide and logs
  // "Fetch API cannot load … due to access control checks" (S12 F5, reproduced locally); aborted first, it stays quiet.
  // beforeunload is listened to only while a read is in flight (a beforeunload listener can keep a page out of the
  // back/forward cache). The page may stay after it (a download link, a cancelled leave) or come back from that cache
  // (pageshow): the aborted read is then made again, so open cards and badges never go missing.
  private onHide = () => { this.abort(); this.rearmLater(); };
  private onShow = (e: Event) => { if ((e as PageTransitionEvent).persisted) { this.clearRearm(); this.reseed(); } };
  private rearm: ReturnType<typeof setTimeout> | null = null;
  private rearmLater() {
    this.clearRearm();
    // A page that really leaves never runs this timer; one that stayed (or was restored) reads the asks again.
    this.rearm = setTimeout(() => { this.rearm = null; this.reseed(); }, REARM_MS);
  }
  private clearRearm() { if (this.rearm) { clearTimeout(this.rearm); this.rearm = null; } }
  private listenLeave(on: boolean) {
    if (typeof window === "undefined") return;
    if (on) window.addEventListener("beforeunload", this.onHide);
    else window.removeEventListener("beforeunload", this.onHide);
  }
  constructor(private client: HermesClient) {}

  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    if (this.subs.size === 1) this.start();
    return () => { this.subs.delete(fn); if (!this.subs.size) this.stop(); };
  };
  /** Every GET asks answer (the chat page folds the asks into its swarm store). */
  onSeed(fn: (asks: SwarmAsk[]) => void): () => void {
    this.seeds.add(fn);
    return () => { this.seeds.delete(fn); };
  }
  private set(next: AsksBySession) { if (next !== this.map) { this.map = next; for (const f of this.subs) f(); } }
  /** The open asks of one chat. */
  asksOf(sid: string): SwarmAsk[] { return [...this.asks.values()].filter((a) => a.session_id === sid); }
  add(sid: string, requestId: string, ask?: SwarmAsk) {
    if (this.done.has(requestId)) return;
    if (ask) this.asks.set(requestId, { ...ask, session_id: sid });
    const m = this.map;
    if (m.get(sid)?.has(requestId)) return;
    const n = new Map(m); n.set(sid, new Set([...(m.get(sid) ?? []), requestId])); this.set(n);
  }
  settle(sid: string, requestId: string) {
    this.done.add(requestId);
    if (this.done.size > 500) this.done.delete(this.done.values().next().value as string);
    this.asks.delete(requestId);
    const m = this.map;
    if (!m.get(sid)?.has(requestId)) return;
    const n = new Map(m); const set = new Set(m.get(sid)); set.delete(requestId);
    if (set.size) n.set(sid, set); else n.delete(sid);
    this.set(n);
  }
  /** Re-reads the open asks (coalesced: at most one read in flight, one more queued). */
  reseed = () => {
    if (this.timer || !this.subs.size) return;
    if (this.busy) { this.again = true; return; }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.busy = true;
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      this.ctl = ctl;
      this.listenLeave(true);
      void fetchAsks(this.client, ctl?.signal).then((asks) => {
        // aborted: abort() already let go of it (a read started since then is not this one's to touch)
        if (ctl && (ctl.signal.aborted || this.ctl !== ctl)) return;
        this.ctl = null;
        this.listenLeave(false);
        this.busy = false;
        if (asks && this.subs.size) {
          const open = asks.filter((a) => !this.done.has(a.request_id));
          const n = new Map<string, Set<string>>();
          for (const a of open) n.set(a.session_id, new Set([...(n.get(a.session_id) ?? []), a.request_id]));
          this.asks = new Map(open.map((a) => [a.request_id, a]));
          this.set(n);
          for (const f of this.seeds) f(open);
        }
        if (this.again) { this.again = false; this.reseed(); }
      });
    }, 0);
  };
  private abort() {
    const ctl = this.ctl;
    this.ctl = null;
    this.again = false;
    this.listenLeave(false);
    if (ctl) this.busy = false;   // the aborted read's answer is ignored: a reseed may start a new one at once
    if (ctl && !ctl.signal.aborted) ctl.abort();
  }
  private start() {
    if (typeof window !== "undefined") { window.addEventListener("pagehide", this.onHide); window.addEventListener("pageshow", this.onShow); }
    const ev = this.client.events;
    if (!ev) { this.reseed(); return; }
    this.offs = [
      ev.on("swarm.ask", (b) => this.add(b.sessionId, b.ask.request_id, b.ask as unknown as SwarmAsk)),
      ev.on("swarm.ask.done", (b) => this.settle(b.sessionId, b.requestId)),
      ev.onSocket("open", () => this.reseed()),
      // The instance woke (asks raised while it slept or while its tunnel was down): read them again.
      ev.onSocket("instance", ({ status }) => { if (status === "running") this.reseed(); }),
      ev.on("session.activity", (a) => {
        const was = this.states.get(a.sessionId);
        if (!a.runState || a.runState === was) return;
        this.states.set(a.sessionId, a.runState);
        const active = (s?: string) => s === "running" || s === "waiting_for_approval";
        if (a.runState === "waiting_for_approval" || (active(a.runState) && !active(was))) this.reseed();
      }),
    ];
    this.reseed();
  }
  private stop() {
    for (const off of this.offs) off();
    this.offs = [];
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (typeof window !== "undefined") { window.removeEventListener("pagehide", this.onHide); window.removeEventListener("pageshow", this.onShow); }
    this.clearRearm();
    this.abort();
  }
}
const stores = new WeakMap<HermesClient, HelperAsks>();
export function helperAsks(client: HermesClient): HelperAsks {
  let s = stores.get(client);
  if (!s) { s = new HelperAsks(client); stores.set(client, s); }
  return s;
}
/** The open helper asks per chat, live (null client = none). */
export function useHelperAsks(client: HermesClient | null): AsksBySession {
  const s = client ? helperAsks(client) : null;
  return useSyncExternalStore(s ? s.subscribe : noSub, () => s?.map ?? NO_ASKS, () => NO_ASKS);
}
const noSub = () => () => undefined;
