// Swarm runs in the chat UI (docs/SWARM.md §8): the per-chat store fed by chat events and snapshots, which run each
// delegate_task call stands for, and device facts for the member chips. Pure apart from the store's fetches.
import { cleanHelperTitle, needsCleaning } from "../components/app/chat/team/dock-text";
import {
  applySwarmAsk, applySwarmAskDone, applySwarmEvent, assignRuns, emptySwarm, isInstanceAsleep, isSwarmApprovalEvent, isSwarmRunActive, LIVE_ASK_GRACE_MS, mergeSnapshot,
  helperTitle, reportText, openQuestions, swarmMs, effectiveRunStatus,
  type ComputerNode, type HermesClient, type SwarmAsk, type SwarmAskOutcome, type SwarmLiveEvents, type SwarmMessage, type SwarmNotice, type SwarmState, type UiSwarmRun,
} from "@hermes/client";
import { isSwarmEventType } from "@hermes/protocol";
import type { UiMessage } from "./chat";

export { isSwarmEventType, isSwarmApprovalEvent };

export const DELEGATE_TOOLS = new Set(["delegate_task"]);
export const isDelegateTool = (name: string) => DELEGATE_TOOLS.has(name);
/** Calls that start helpers: a delegate_task subagent run, or a coding agent (`code_delegate`: member `coder:*`). A chat
 * whose history shows one reads its runs at once on open (the Run card / helpers tray); the Run card itself is only for
 * delegate_task (a code_delegate shows its own delegation card). */
export const startsHelpers = (name: string) => isDelegateTool(name) || name === "code_delegate";

/** Where each delegate_task call's Run card goes: ui call id → run id; `hidden` = later calls of a turn that already has its card. */
export interface SwarmIndex { byCall: ReadonlyMap<string, string>; hidden: ReadonlySet<string> }
export const EMPTY_INDEX: SwarmIndex = { byCall: new Map(), hidden: new Set() };

export function swarmIndex(messages: UiMessage[], runs: UiSwarmRun[]): SwarmIndex {
  if (!runs.length) return EMPTY_INDEX;
  const calls: Array<{ id: string; callId?: string; startedAt: number | null; turn: string }> = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const t of m.tools) if (isDelegateTool(t.name)) calls.push({ id: t.id, callId: t.callId, startedAt: t.startedAt ?? m.startedAt ?? null, turn: m.id });
  }
  if (!calls.length) return EMPTY_INDEX;
  const byCall = assignRuns(calls, runs);
  const turns = new Set([...byCall.keys()].map((id) => calls.find((c) => c.id === id)!.turn));
  const hidden = new Set(calls.filter((c) => !byCall.has(c.id) && turns.has(c.turn)).map((c) => c.id));
  return { byCall, hidden };
}

/** Runs no delegate_task call of the thread stands for (a run started by `run_start`, or before history loaded): shown after the last turn. */
export function orphanRuns(index: SwarmIndex, runs: UiSwarmRun[]): UiSwarmRun[] {
  const placed = new Set(index.byCall.values());
  return runs.filter((r) => !placed.has(r.id) && Object.values(r.members).some((m) => m.kind !== "root"));
}

/**
 * Turn parts with Run cards: a delegate_task call that has a run becomes a `run` part in its place; the turn's other
 * delegate_task calls (helpers of the same run) leave the tool rows. Calls of no run stay rows (older instances).
 */
export function withRuns<P extends { kind: string; key: string }, C extends { id: string }>(
  parts: P[], index: SwarmIndex, callsOf: (p: P) => C[] | null, make: (p: P, calls: C[], key: string) => P,
): Array<P | { kind: "run"; runId: string; key: string; callId: string }> {
  if (!index.byCall.size && !index.hidden.size) return parts;
  const out: Array<P | { kind: "run"; runId: string; key: string; callId: string }> = [];
  for (const p of parts) {
    const calls = callsOf(p);
    if (!calls || !calls.some((c) => index.byCall.has(c.id) || index.hidden.has(c.id))) { out.push(p); continue; }
    let group: C[] = [];
    const flush = () => { if (group.length) { out.push(make(p, group, `g${group[0]!.id}`)); group = []; } };
    for (const c of calls) {
      const run = index.byCall.get(c.id);
      if (run) { flush(); out.push({ kind: "run", runId: run, key: `r${c.id}`, callId: c.id }); }
      else if (!index.hidden.has(c.id)) group.push(c);
    }
    flush();
  }
  return out;
}

/* ---------------- devices ---------------- */

export type DeviceOs = "macos" | "windows" | "linux" | "phone" | "cloud" | "other";

/** The OS of the computer a member is pinned to: the paired node's platform/os, else a guess from its name. */
export function deviceOs(node: string | null, nodes: readonly ComputerNode[] | null): DeviceOs {
  if (!node) return "cloud";
  const k = node.toLowerCase();
  const n = nodes?.find((x) => [x.id, x.node_id, x.name, x.host_name].some((v) => v && v.toLowerCase() === k));
  const os = (n?.platform ?? n?.os ?? "").toLowerCase();
  if (/mac|darwin/.test(os)) return "macos";
  if (/win/.test(os)) return "windows";
  if (/linux|ubuntu|debian|fedora/.test(os)) return "linux";
  if (/ios|android/.test(os)) return "phone";
  if (/\b(mac|macbook|imac|mac mini|mac studio)\b|’s mac|'s mac/i.test(node)) return "macos";
  if (/\b(windows|pc|surface|thinkpad)\b/i.test(node)) return "windows";
  if (/\b(linux|ubuntu|debian|server)\b/i.test(node)) return "linux";
  if (/\b(iphone|ipad|android|pixel|phone)\b/i.test(node)) return "phone";
  return "other";
}
/** The display name of the device (the node's name when the event gave its id). */
export function deviceName(node: string, nodes: readonly ComputerNode[] | null): string {
  const k = node.toLowerCase();
  return nodes?.find((x) => [x.id, x.node_id].some((v) => v && v.toLowerCase() === k))?.name ?? node;
}
/** Short device word for the screen chip ("Mac screen: …"). */
export function deviceShort(os: DeviceOs, name: string): string {
  return os === "macos" ? "Mac" : os === "windows" ? "PC" : os === "linux" ? "Linux" : name;
}

/* ---------------- the per-chat store ---------------- */

/**
 * What a helper's chat (`?helper=<run>:<member>`) can say before its tree node exists: "gone" for a bad key or a run
 * that was read without it (member-chat's rule), else "loading" (its run is not read yet: a cold link or push).
 */
export function helperLoadState(k: { runId: string; memberId: string } | null, run: UiSwarmRun | undefined): "loading" | "gone" {
  return k && !run?.loaded ? "loading" : "gone";
}

const REAL_RUN = /^run_[0-9a-f]{6,}$/i;
/** A notice newer than this when it arrives is toasted; older ones (journal replay) only show in the card. */
const FRESH_MS = 30_000;
/**
 * Snapshot re-reads while a run is going (docs/SWARM.md §14.2). Helpers outlive the root turn (they run in the
 * background; their asks come after the turn ended), and their events then reach this tab only through the person's
 * socket (`swarm.event` / `swarm.ask` account frames). While that socket is open (a client with the account feed),
 * events are the only path: a parked run (wake_me, mail, children, the person) sends nothing and is never polled. Only
 * a client without the feed keeps the old quiet-run poll (POLL_MS once no event came for QUIET_MS); while the socket is
 * down the open chat re-reads its active runs every DOWN_POLL_MS. Every re-read is passive (no-wake): a sleeping
 * instance answers `asleep` and is read again once it reports running.
 */
const POLL_MS = 5_000;
const QUIET_MS = 4_000;
const DOWN_POLL_MS = 30_000;
/** Even with a live feed, a quiet active run is re-read this often (while the instance runs): a dropped edge frame is never lost for long. */
const SAFETY_MS = 60_000;

/** What the store needs of the client: snapshot reads, and the account socket's instance signals (§14.2). */
export type SwarmStoreClient = Pick<HermesClient, "swarm"> & { events?: SwarmLiveEvents | null };

const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/**
 * Swarm state of the open chat. chat.tsx feeds it every stream event (`apply`) and opens it per chat (`open`); views
 * read it with useSyncExternalStore. Snapshots (`GET runs/<id>`) fill in what events don't carry (board, mail, rows
 * from before this tab opened) when a chat opens, when a new run shows up, and when a turn ends.
 */
export class SwarmStore {
  private state: SwarmState = emptySwarm();
  private sid: string | null = null;
  private subs = new Set<() => void>();
  private fetched = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private poll: ReturnType<typeof setInterval> | null = null;
  /** Runs whose snapshot fetch is still pending: a poll tick skips them (a slow edge never stacks GETs). */
  private inflight = new Set<string>();
  /** Bumped by dispose(): a fetch started before it is dropped when it lands. */
  private epoch = 0;
  private lastEvent = 0;
  private lastPoll = 0;
  /** The person's socket is open (AppRoot's connection state). */
  private socket = true;
  /** The account feed delivered a swarm frame for this chat (a client without `events` then stops its quiet-run poll too). */
  private proven = false;
  /** Runs whose passive read found the instance asleep: read again when it reports running. */
  private parked = new Set<string>();
  /** An instance signal said it is not running since the last `running`: the active runs are read once it runs again. */
  private dozed = false;
  private offInstance: (() => void) | null = null;
  /** Runs whose snapshot already said they ended: refresh() never reads them again. */
  private settled = new Set<string>();
  /** ensure() reads in flight (a focused helper's run). */
  private ensuring = new Map<string, Promise<void>>();
  /** The account socket closed for good (`closed {final: true}`): nothing re-reads by itself. */
  private halted = false;
  /** Asks of this chat settled while it was open (swarm.ask.done): a stale GET asks copy never re-opens them. */
  private done = new Set<string>();
  /** Fresh notices (budget, session watch, resume): the page toasts them. */
  onNotice: ((n: SwarmNotice) => void) | null = null;

  constructor(private client: SwarmStoreClient) {}

  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  getState = () => this.state;
  get session() { return this.sid; }

  private set(next: SwarmState) {
    if (next === this.state) return;
    this.state = next;
    for (const f of this.subs) f();
    this.polling();
  }

  /** Starts / stops the fallback re-read as runs start and end and as the socket comes and goes. */
  private polling() {
    const live = anyRunActive(this.state) && this.sid !== null && !this.halted;
    if (live && !this.poll) {
      this.listen();
      this.poll = setInterval(() => {
        // Hidden page, or a sleeping instance (nothing to read; its `running` signal reads what was missed).
        if (pageHidden() || this.asleep()) return;
        const now = Date.now();
        // Socket down: every DOWN_POLL_MS. Up with the account feed: a slow safety read. Up without it: whenever it went quiet.
        if (this.socket && now - this.lastEvent < QUIET_MS) return;
        const gap = !this.socket ? DOWN_POLL_MS : this.feedLive ? SAFETY_MS : 0;
        if (gap && now - Math.max(this.lastPoll, this.lastEvent) < gap - POLL_MS / 2) return;
        this.lastPoll = now;
        for (const r of Object.values(this.state.runs)) {
          if (REAL_RUN.test(r.id) && !this.inflight.has(r.id) && isSwarmRunActive(effectiveRunStatus(r))) this.later(r.id, 0, true);
        }
      }, POLL_MS);
    } else if (!live && this.poll) {
      clearInterval(this.poll);
      this.poll = null;
    }
  }

  /**
   * The person's socket opened or closed (AppRoot `onState`). Down: re-read active runs every DOWN_POLL_MS. Back up: one
   * re-read at once (frames sent while it was down are lost).
   */
  setSocket(open: boolean, final = false) {
    // A socket closed for good (signed out, the loop gave up): no fallback reads either, until one opens again.
    if (final && !open) { this.halted = true; if (this.poll) { clearInterval(this.poll); this.poll = null; } }
    if (open) this.halted = false;
    if (open === this.socket) return;
    this.socket = open;
    if (open) { this.lastPoll = Date.now(); this.refresh(); }
    if (this.poll) { clearInterval(this.poll); this.poll = null; }
    this.polling();
  }
  /** True while the account feed is the only path: the socket is open and carries it (a client with `events`, or it delivered). */
  get feedLive() { return this.socket && (this.proven || !!this.client.events); }

  /** The instance is reported not running (asleep, waking, in line): passive reads would only be answered `asleep`. */
  private asleep() {
    const s = this.client.events?.instanceStatus;
    return !!s && s !== "running";
  }
  /** Hears the instance run again (once per store until dispose): re-reads what found it asleep, and the active runs. */
  private listen() {
    const ev = this.client.events;
    if (this.offInstance || !ev) return;
    this.offInstance = ev.onSocket("instance", ({ status }) => {
      if (status !== "running") { this.dozed = true; return; }
      const ids = new Set(this.parked);
      this.parked.clear();
      if (this.dozed && !pageHidden()) for (const r of Object.values(this.state.runs)) if (isSwarmRunActive(effectiveRunStatus(r))) ids.add(r.id);
      this.dozed = false;
      for (const id of ids) if (REAL_RUN.test(id)) this.later(id, 400, true);
    });
  }

  /**
   * The chat unmounted: stops the poll and every pending snapshot timer, and drops fetches still in flight. Not final
   * (StrictMode re-mounts the same memoized store): a later open() starts it again.
   */
  dispose() {
    this.epoch++;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.inflight.clear();
    this.fetched.clear();
    this.ensuring.clear();
    this.parked.clear();
    this.offInstance?.();
    this.offInstance = null;
    this.sid = null;
    this.proven = false;
  }

  /** Re-reads one run now (after an action: an approval answered, a helper stopped). The person acted: it may wake. */
  reload(runId: string) {
    if (REAL_RUN.test(runId)) this.later(runId, 300, true, true);
  }

  /**
   * A helper's chat is open (a link or push: `?helper=<run>:<member>`) for a run this chat has not read: reads it now (a
   * waking read: the person opened it). Resolves when the read settles, loaded or not. A run of another chat is dropped.
   */
  ensure(runId: string): Promise<void> {
    if (!REAL_RUN.test(runId) || !this.sid || this.state.runs[runId]?.loaded) return Promise.resolve();
    let p = this.ensuring.get(runId);
    if (!p) {
      this.fetched.add(runId);
      clearTimeout(this.timers.get(runId));
      this.timers.delete(runId);
      const done = () => { if (this.ensuring.get(runId) === p) this.ensuring.delete(runId); };
      p = this.fetch(runId, true).then(done, done);
      this.ensuring.set(runId, p);
    }
    return p;
  }

  /** Switches to chat `sid` (clears the previous chat's runs). `load`: fetch its runs now (the history has helpers). */
  private warned = false;
  open(sid: string | null, load: boolean, passive = false) {
    if (sid !== this.sid) {
      this.sid = sid;
      this.proven = false;
      this.done.clear();
      this.fetched.clear();
      this.settled.clear();
      this.parked.clear();
      this.ensuring.clear();
      for (const t of this.timers.values()) clearTimeout(t);
      this.timers.clear();
      this.set(emptySwarm());
    }
    // `passive`: no delegation call in the loaded history page (helpers can be older): a read that never wakes a sleeping
    // instance, so reopening any chat that ever had helpers shows its tray without waking every idle chat.
    const key = load ? "*" : passive ? "*p" : null;
    if (sid && key && !this.fetched.has(key) && !(key === "*p" && this.fetched.has("*"))) {
      this.fetched.add(key);
      const epoch = this.epoch;
      void this.client.swarm.snapshots(sid, load ? undefined : { noWake: true }).then((snaps) => {
        if (this.epoch !== epoch || this.sid !== sid) return;
        for (const s of snaps) if (s?.run?.id && !isSwarmRunActive(s.run.status)) this.settled.add(s.run.id);
        this.set(snaps.reduce(mergeSnapshot, this.state));
      }, (e) => {
        if (key === "*p") this.fetched.delete(key);   // asleep: a later open (or the wake read) tries again
        if (!isInstanceAsleep(e) && !this.warned) { this.warned = true; console.warn("[swarm] reading this chat's helpers failed", e); }
      });
    }
  }

  /**
   * One chat event (any type; non-swarm ones are ignored). Helper `approval.*` events (with `swarm{}`) are folded too:
   * the store's `run.approvals` is the one list every view reads. `via: "account"` = it came on the person's socket
   * (`swarm.event`): the feed works for this chat, so the fallback poll stops.
   */
  apply(sid: string, type: string, raw: unknown, now = Date.now(), via: "stream" | "account" = "stream") {
    const approval = isSwarmApprovalEvent(type);
    if (!isSwarmEventType(type) && !approval) return;
    // A new chat adopts the session of its own first stream event; another chat's account frames never take it over.
    if (this.sid !== sid) { if (this.sid === null && via === "stream") this.sid = sid; else return; }
    if (via === "account") this.proven = true;
    const before = this.state;
    const next = applySwarmEvent(before, type, raw, now);
    if (approval && next === before) return;   // not a helper's (the root turn's own asks are the bubble's)
    this.lastEvent = Date.now();
    this.set(next);
    if (approval) {
      // A new helper ask: confirm with the run's snapshot once the emit/GET race window has passed (a replayed ask that
      // was answered long ago leaves; the snapshot also brings the member rows of an ask that raced its member).
      if (type === "approval.request") { const r = ((raw ?? {}) as { swarm?: { run_id?: unknown } }).swarm?.run_id; if (typeof r === "string") this.later(r, LIVE_ASK_GRACE_MS + 500, true); }
      return;
    }
    if (type === "swarm.notice" && next !== before) {
      const r = (raw ?? {}) as { at?: number | string; ts?: number | string };
      const at = swarmMs(r.at ?? r.ts ?? null);
      const all = [...next.notices, ...Object.values(next.runs).flatMap((x) => x.notices)];
      const n = all.reduce<SwarmNotice | null>((a, x) => (!a || x.at >= a.at ? x : a), null);
      if (n && (at === null || now - at < FRESH_MS)) this.onNotice?.(n);
    }
    // A run this tab has not loaded yet: its snapshot (board, mail, rows) shortly, once the burst of starts is in.
    for (const id of Object.keys(next.runs)) if (!before.runs[id] && REAL_RUN.test(id)) this.later(id, 1200);
  }

  /** Account `swarm.ask` (§14.2): a helper of this chat asks. Other chats' asks are the sidebar's, not this store's. */
  applyAsk(sid: string, ask: SwarmAsk, now = Date.now()) {
    if (this.sid !== sid || this.done.has(ask.request_id)) return;   // (a GET asks reply older than its swarm.ask.done)
    this.lastEvent = Date.now();
    const before = this.state;
    this.set(applySwarmAsk(before, ask, now));
    if (!before.runs[ask.swarm_run_id] && REAL_RUN.test(ask.swarm_run_id)) this.later(ask.swarm_run_id, 300);
  }
  /** Account `swarm.ask.done` (§14.2): settled anywhere, resolved here. */
  applyAskDone(sid: string, body: { requestId: string; outcome: SwarmAskOutcome; choice?: string | null; via?: string | null }, now = Date.now()) {
    if (this.sid !== sid) return;
    this.done.add(body.requestId);
    this.set(applySwarmAskDone(this.state, body, now));
  }

  /**
   * Re-reads the chat's runs that may have changed unseen (a turn ended: final costs, results, the board; the socket came
   * back): those still going, and those whose ending no snapshot has shown yet. A run read as ended is never read again.
   * `asks`: only runs with an open ask (a helper of the open chat waits for the person; GET asks brings missed ones).
   * Passive (no-wake) and only while the page is visible: a hidden page reads nothing.
   */
  refresh(only?: "asks") {
    if (pageHidden()) return;
    for (const r of Object.values(this.state.runs)) {
      if (!REAL_RUN.test(r.id)) continue;
      if (this.settled.has(r.id) && !isSwarmRunActive(effectiveRunStatus(r))) continue;
      if (only === "asks" && !r.approvals.length && !openQuestions(r).length) continue;
      this.later(r.id, 400, true);
    }
  }

  /** A snapshot read in `ms`. Passive (no-wake) unless `wake` (the person acted). `again`: even if it was read before. */
  private later(runId: string, ms: number, again = false, wake = false) {
    if (!again && this.fetched.has(runId)) return;
    this.fetched.add(runId);
    clearTimeout(this.timers.get(runId));
    this.timers.set(runId, setTimeout(() => {
      this.timers.delete(runId);
      void this.fetch(runId, wake);
    }, ms));
  }

  private fetch(runId: string, wake: boolean): Promise<void> {
    const sid = this.sid;
    const epoch = this.epoch;
    this.inflight.add(runId);
    return this.client.swarm.run(runId, wake ? undefined : { noWake: true })
      .then((snap) => {
        if (this.epoch !== epoch || this.sid !== sid || !snap?.run) return;
        // A link's run that is not this chat's never joins its tree.
        if (wake && typeof snap.run.root_session_id === "string" && snap.run.root_session_id && snap.run.root_session_id !== sid) return;
        this.parked.delete(runId);
        if (!isSwarmRunActive(snap.run.status)) this.settled.add(runId); else this.settled.delete(runId);
        this.set(mergeSnapshot(this.state, snap));
      }, (e: unknown) => {
        // Asleep (§14.2 no-wake): read again when it reports running; without that signal the next poll tries again.
        if (this.epoch !== epoch || this.sid !== sid || !isInstanceAsleep(e)) return;
        this.parked.add(runId);
        this.listen();
      })
      // A fetch from before dispose() must not clear the mark of one started after it (StrictMode re-mount).
      .finally(() => { if (this.epoch === epoch) this.inflight.delete(runId); });
  }

  /** A message this device just sent (an answer or a steer), shown before its event comes back. */
  local(runId: string, m: Omit<SwarmMessage, "id" | "created_at">) {
    const id = -Date.now();
    this.set(applySwarmEvent(this.state, "swarm.message", { swarm_run_id: runId, message: { ...m, id, created_at: Date.now() / 1000 } }));
  }
}

/** Any run of the chat still going (the card timers tick; the chat menu offers "Notify me when done"). */
export const anyRunActive = (s: SwarmState) => Object.values(s.runs).some((r) => isSwarmRunActive(effectiveRunStatus(r)));

/* ---------------- plain-language titles ---------------- */

/** A short human title for a helper from its task text: the first line/sentence, markup stripped, cut at a word. */
export function goalTitle(goal: string | null | undefined): string {
  const base = helperTitle(goal);
  // "claude-code: The user requested to use Claude Code to ..." reads "Claude Code · ..." (chat/team/dock-text.ts).
  return needsCleaning(base) ? cleanHelperTitle(base) || base : base;
}

/**
 * A helper's reply as people read it: its final message is often the run contract's JSON envelope
 * ({"status":"done","summary":"…"}, maybe in a ```json fence), which shows as its summary (else result, else error) with
 * its line breaks kept. Anything else comes back unchanged.
 */
export function contractReply(text: string): string {
  const t = text.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, "$1").trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return text;
  try {
    const o = JSON.parse(t) as Record<string, unknown>;
    if (!o || typeof o !== "object" || typeof o.status !== "string") return text;
    for (const v of [o.summary, o.result, o.error]) if (typeof v === "string" && v.trim()) return v.trim();
    return text;
  } catch { return text; }
}

/**
 * The text a helper is writing right now, as people read it: while it writes its contract reply
 * ({"status":"done","summary":"…), only the summary so far shows (nothing until the summary starts).
 */
export function liveReply(text: string): string {
  const t = text.replace(/^\s*```(?:json)?\s*/i, "");
  if (!/^\s*\{\s*"/.test(t) || !/^\s*\{\s*"(status|summary|result|error)"/.test(t)) return text;
  if (/\}\s*(```)?\s*$/.test(t)) { const done = contractReply(t.replace(/```\s*$/, "")); if (done !== t.replace(/```\s*$/, "")) return done; }
  const m = /"(?:summary|result)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(t);
  if (!m) return "";
  return m[1]!.replace(/\\$/, "").replace(/\\(["\\/])/g, "$1").replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** The readable text of a helper's result on one line: a JSON envelope ({"status":"done","summary":"…"}), fenced or cut
 *  off, shows its summary (@hermes/client reportText); never the raw JSON. */
export function resultText(raw: string | null | undefined): string {
  return reportText(raw).replace(/\s+/g, " ").trim();
}
