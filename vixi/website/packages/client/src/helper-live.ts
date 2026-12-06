// Swarm routes of the per-person live channel (docs/SWARM.md §14.2-§14.4) on top of the §7 SwarmApi: open helper asks
// across every chat, watching one helper's live text, its full transcript reply (cursor, live text, source), and passive
// reads that never wake a sleeping instance (`x-hermes-no-wake: 1`). `client.swarm` is a SwarmLiveApi.
import type { SwarmAsk, SwarmAsksReply, SwarmMemberStatus, SwarmOkReply, SwarmRun, SwarmRunSnapshot, SwarmTranscriptReply, SwarmWatchReply } from "@hermes/protocol";
import { SWARM_MEMBER_STATUSES } from "@hermes/protocol";
import { SwarmApi } from "./swarm";
import type { AccountEvents } from "./account-events";

/** The request function `client.swarm` is built with (the client's edge `request`). */
export type SwarmRequest = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
/** `GET asks`; `asleep: true` = the instance sleeps and was not woken for this read (the list is unknown, not empty). */
export type SwarmAsksResult = SwarmAsksReply & { asleep?: boolean };
/** Options of a read. `noWake`: a passive refresh, answered `asleep` (an error, see isInstanceAsleep) instead of waking. */
export interface SwarmReadOptions { noWake?: boolean; signal?: AbortSignal }
export interface SwarmTranscriptOptions extends SwarmReadOptions {
  /** The `cursor` of the previous reply: only newer messages come back (absent/null = the whole transcript). */
  after?: string | null;
}
export interface SwarmWatchLoopOptions {
  /**
   * A renewal failed. Retried at the next beat, except: asleep (isInstanceAsleep) pauses the loop until the instance runs
   * again; 401/403 (no access), 404 (`not_running`: the member is no longer active; or an instance without watch) and 405
   * stop renewing.
   */
  onError?: (e: unknown) => void;
}
/** What watchLoop needs of `client.events`: the socket signals that end a pause, and the instance status last reported. */
export type SwarmLiveEvents = Pick<AccountEvents, "onSocket"> & { readonly instanceStatus?: string | null };

/** Header of a passive read: the edge answers 503 `asleep` instead of waking a sleeping instance (§14.2). */
export const NO_WAKE_HEADER = "x-hermes-no-wake";
/** Default lease of a watch (`ttl_s` when the instance did not say) and how long before it ends a renewal goes out. */
const WATCH_TTL_S = 20;
const WATCH_RENEW_EARLY_S = 5;
/**
 * An asleep instance is tried again this often only when no signal will say it woke: without an events source, or while
 * it is reported running but the edge has no tunnel yet (the tunnel's own "running" is not broadcast twice).
 */
const WATCH_ASLEEP_RETRY_S = 60;
/** A renewal failing with one of these ends the loop's renewals: no access, the member no longer runs (404
 * `not_running`), or an instance without the watch route. */
const WATCH_FATAL = new Set<unknown>([401, 403, 404, 405]);
const NO_WAKE: RequestInit["headers"] = { [NO_WAKE_HEADER]: "1" };

const BASE = "/u/hermes-cloud/swarm";
const enc = encodeURIComponent;
const errOf = (e: unknown) => (e && typeof e === "object" ? (e as { status?: unknown; code?: unknown }) : {});

/** The edge refused a `noWake` read because the instance sleeps (503 `asleep`; an early edge build said 409). */
export function isInstanceAsleep(e: unknown): boolean {
  const { status, code } = errOf(e);
  return code === "asleep" && (status === 503 || status === 409);
}

/**
 * An open ask as clients keep it, from a `GET asks` row or a `swarm.ask` event's `ask` (pass the event's `sessionId`, which
 * wins over the row's). Null for anything without a string `request_id` and `session_id`. `path` defaults to [].
 */
export function toSwarmAsk(row: unknown, sessionId?: string): SwarmAsk | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const r = row as Partial<SwarmAsk> & Record<string, unknown>;
  const session = sessionId ?? r.session_id;
  if (typeof r.request_id !== "string" || !r.request_id || typeof session !== "string" || !session) return null;
  return { ...r, session_id: session, path: Array.isArray(r.path) ? r.path : [] } as SwarmAsk;
}

const readInit = (o: SwarmReadOptions | undefined): RequestInit => ({
  ...(o?.signal ? { signal: o.signal } : {}),
  ...(o?.noWake ? { headers: { [NO_WAKE_HEADER]: "1" } } : {}),
});

export class SwarmLiveApi extends SwarmApi {
  // SwarmApi keeps its request function private: this class holds its own reference to the same one.
  private readonly call: SwarmRequest;
  private readonly events: () => SwarmLiveEvents | null | undefined;
  /**
   * Live watchLoops per run+member. Only for an older instance (its watch has no `watch_id`, one lease per member): a
   * stopping loop sends its plain `unwatch` only when no other loop still watches that member.
   */
  private readonly watchers = new Map<string, Set<object>>();
  /**
   * `events`: where watchLoop hears that a sleeping instance runs again (`client.events`, read lazily). Without it an
   * asleep watch is retried every 60 s instead.
   */
  constructor(req: SwarmRequest, events?: () => SwarmLiveEvents | null | undefined) {
    super(req);
    this.call = req;
    this.events = events ?? (() => null);
  }

  /** A chat's runs, newest first (404 = no swarms: []). `noWake`: a sleeping instance throws `asleep` instead of waking. */
  override async runs(sessionId: string, opts?: SwarmReadOptions): Promise<SwarmRun[]> {
    try {
      const r = await this.call<{ runs?: SwarmRun[] }>(`${BASE}/runs?session=${enc(sessionId)}`, readInit(opts));
      return Array.isArray(r?.runs) ? r.runs : [];
    } catch (e) {
      if (errOf(e).status === 404) return [];
      throw e;
    }
  }

  /** One run's snapshot. `noWake` for passive refreshes (a sleeping instance throws `asleep`: isInstanceAsleep). */
  override run(runId: string, opts?: SwarmReadOptions): Promise<SwarmRunSnapshot> {
    return this.call<SwarmRunSnapshot>(`${BASE}/runs/${enc(runId)}`, readInit(opts));
  }

  /**
   * Every open helper ask across the person's chats (§14.2: cold open, reconnect, sidebar badge). Never wakes the
   * instance: asleep → `{asks: [], asleep: true}`; an instance without the route (404) → `{asks: []}`; other errors throw.
   */
  async asks(opts?: Omit<SwarmReadOptions, "noWake">): Promise<SwarmAsksResult> {
    let r: unknown;
    try {
      r = await this.call<SwarmAsksReply>(`${BASE}/asks`, readInit({ ...opts, noWake: true }));
    } catch (e) {
      if (isInstanceAsleep(e)) return { asks: [], asleep: true };
      if (errOf(e).status === 404) return { asks: [] };
      throw e;
    }
    const rows: unknown[] = Array.isArray(r) ? r : Array.isArray((r as { asks?: unknown } | null)?.asks) ? (r as { asks: unknown[] }).asks : [];
    const seen = new Set<string>();
    const asks: SwarmAsk[] = [];
    for (const row of rows) {
      const a = toSwarmAsk(row);
      if (!a || seen.has(a.request_id)) continue;
      seen.add(a.request_id);
      asks.push(a);
    }
    return { asks };
  }

  /**
   * §14.3: stream this helper's assistant text (`subagent.text` as `swarm.event`) while watched; renew within `ttl_s`.
   * `watchId`: the lease this screen got from its first watch (absent = start a new lease). The reply's `watch_id` (an
   * older instance sends none) is what renewals and `unwatch` send back. Never wakes the instance (`x-hermes-no-wake`):
   * a sleeping one throws `asleep` (isInstanceAsleep).
   */
  async watch(runId: string, memberId: string, watchId?: string | null): Promise<SwarmWatchReply> {
    const r = await this.call<Partial<SwarmWatchReply> | undefined>(this.watchPath(runId, memberId), { method: "POST", json: watchId ? { watch_id: watchId } : {}, headers: NO_WAKE });
    const ttl = typeof r?.ttl_s === "number" && Number.isFinite(r.ttl_s) && r.ttl_s > 0 ? r.ttl_s : WATCH_TTL_S;
    const { watch_id: id, ...rest } = r ?? {};
    return { ...rest, ok: r?.ok !== false, ttl_s: ttl, ...(typeof id === "string" && id ? { watch_id: id } : {}) };
  }

  /**
   * Stop watching (the lease would also run out by itself after `ttl_s`). Never wakes the instance. `watchId` ends only
   * that screen's lease; without one (an older instance) the plain DELETE, which a current instance ignores.
   */
  unwatch(runId: string, memberId: string, watchId?: string | null): Promise<SwarmOkReply> {
    const q = watchId ? `?watch_id=${enc(watchId)}` : "";
    return this.call<SwarmOkReply>(`${this.watchPath(runId, memberId)}${q}`, { method: "DELETE", headers: NO_WAKE });
  }

  /**
   * Watches a helper until the returned function is called (one loop per screen or view): its own lease (§14.3), renewed
   * with its `watch_id` `ttl_s - 5` s after each reply (15 s on the default 20 s lease). Other failures are retried at
   * the next beat, except:
   * - asleep: the loop pauses (no timer, nothing keeps the instance up) and renews once at once when the account socket
   *   (re)opens or an `instance` signal says `running`. While the instance is reported running but the edge still says
   *   asleep (no tunnel yet), and always without an events source, it retries every 60 s instead.
   * - 401/403/404/405: renewals stop for good (404 `not_running`: the member no longer works).
   * Stop ends this loop's own lease (`unwatch` with its `watch_id`, after an in-flight renewal settles; errors
   * swallowed): another screen's lease on the same member is never touched. An older instance (no `watch_id`, one lease
   * per member): the plain `unwatch`, unless another loop of this SwarmLiveApi still watches the same member (a remount
   * starts the new loop before the old one stops: its watch must survive).
   */
  watchLoop(runId: string, memberId: string, opts: SwarmWatchLoopOptions = {}): () => void {
    const key = JSON.stringify([runId, memberId]);
    const self = {};
    let peers = this.watchers.get(key);
    if (!peers) { peers = new Set(); this.watchers.set(key, peers); }
    peers.add(self);
    const leave = () => {
      const s = this.watchers.get(key);
      if (s?.delete(self) && !s.size) this.watchers.delete(key);
    };
    let stopped = false;
    let ended = false; // renewals stopped for good (401/403/404/405)
    let watchId: string | null = null; // this loop's lease (null: none yet, or an older instance)
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inflight: Promise<void> | null = null;
    let offResume: (() => void) | null = null;
    const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const unpause = () => { offResume?.(); offResume = null; };
    const resume = () => {
      if (stopped || !offResume) return; // only a paused loop resumes (the second of two signals finds it running)
      unpause();
      clearTimer();
      beat();
    };
    const pause = () => {
      const ev = this.events();
      if (!ev) { timer = setTimeout(beat, WATCH_ASLEEP_RETRY_S * 1000); return; }
      const offs = [
        ev.onSocket("open", resume),
        ev.onSocket("instance", ({ status }) => {
          if (status === "running") resume();
          else clearTimer(); // asleep / waking again: wait for the next signal
        }),
      ];
      offResume = () => { for (const off of offs) off(); };
      if (ev.instanceStatus === "running") timer = setTimeout(resume, WATCH_ASLEEP_RETRY_S * 1000);
    };
    const beat = () => {
      timer = null;
      if (stopped) return;
      inflight = this.watch(runId, memberId, watchId).then(
        (r): number | "asleep" | null => {
          if (r.watch_id) watchId = r.watch_id;
          return Math.max(1, r.ttl_s - WATCH_RENEW_EARLY_S);
        },
        (e: unknown) => {
          try { opts.onError?.(e); } catch { /* the caller's bug must not end the loop */ }
          if (isInstanceAsleep(e)) return "asleep";
          return WATCH_FATAL.has(errOf(e).status) ? null : WATCH_TTL_S - WATCH_RENEW_EARLY_S;
        },
      ).then((next) => {
        inflight = null;
        if (next === null) { ended = true; leave(); return; }
        if (stopped) return;
        if (next === "asleep") pause();
        else timer = setTimeout(beat, next * 1000);
      });
    };
    beat();
    return () => {
      if (stopped) return;
      stopped = true;
      clearTimer();
      unpause();
      leave();
      const bye = () => {
        if (ended) return;
        // Its own lease: only this screen's. An older instance's one shared lease: a newer loop of this member owns it now.
        if (!watchId && this.watchers.has(key)) return;
        this.unwatch(runId, memberId, watchId).catch(() => undefined);
      };
      if (inflight) void inflight.then(bye); else bye();
    };
  }

  /**
   * §14.3 the member's transcript, the full reply: `session_id`, `messages`, `cursor` (pass back as `after` for only newer
   * messages), `source`, `live_text` (with its position `live_gen` / `live_end`), `status`, `truncated`. An older
   * instance's bare list / `{data}` → `{messages}`.
   */
  override async transcript(runId: string, memberId: string, opts?: SwarmTranscriptOptions): Promise<SwarmTranscriptReply> {
    const after = typeof opts?.after === "string" && opts.after ? `&after=${enc(opts.after)}` : "";
    const r = await this.call<unknown>(`${BASE}/members/${enc(memberId)}/transcript?run=${enc(runId)}${after}`, readInit(opts));
    return normaliseTranscript(r);
  }

  private watchPath(runId: string, memberId: string) { return `${BASE}/runs/${enc(runId)}/members/${enc(memberId)}/watch`; }
}

const SOURCES = ["gateway", "remote", "store"] as const;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** A transcript reply with every field type-checked (a field of the wrong type is left out). */
export function normaliseTranscript(r: unknown): SwarmTranscriptReply {
  if (Array.isArray(r)) return { messages: r as SwarmTranscriptReply["messages"] };
  if (!r || typeof r !== "object") return { messages: [] };
  const o = r as Record<string, unknown>;
  const rows = Array.isArray(o.messages) ? o.messages : Array.isArray(o.data) ? o.data : [];
  const out: SwarmTranscriptReply = { messages: rows.filter((m) => !!m && typeof m === "object") as SwarmTranscriptReply["messages"] };
  if (typeof o.session_id === "string") out.session_id = o.session_id;
  if (o.cursor === null) out.cursor = null;
  else if (typeof o.cursor === "string" || (typeof o.cursor === "number" && Number.isFinite(o.cursor))) out.cursor = String(o.cursor);
  if ((SOURCES as readonly unknown[]).includes(o.source)) out.source = o.source as SwarmTranscriptReply["source"];
  if (o.live_text === null || typeof o.live_text === "string") out.live_text = o.live_text;
  if (o.live_gen === null || isCount(o.live_gen)) out.live_gen = o.live_gen;
  if (o.live_end === null || isCount(o.live_end)) out.live_end = o.live_end;
  if ((SWARM_MEMBER_STATUSES as readonly unknown[]).includes(o.status)) out.status = o.status as SwarmMemberStatus;
  if (typeof o.truncated === "boolean") out.truncated = o.truncated;
  return out;
}
