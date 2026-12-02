// Swarm runs in a chat (docs/SWARM.md §6-§8): a pure reducer that folds `subagent.*` + `swarm.*` stream events and
// `GET swarm/runs/<id>` snapshots into one run tree per run, plus the helpers the Run card needs. Tolerant of events in
// any order, replays (journal on reload) and snapshots that overlap live events: nothing is ever counted twice.
import type {
  SwarmAnswerBody, SwarmApproval, SwarmApprovalBody, SwarmAsk, SwarmAskOutcome, SwarmBoardItem, SwarmMember, SwarmMemberKind, SwarmMemberStatus, SwarmMessage, SwarmOkReply, SwarmPatchRunBody,
  SwarmPathStep, SwarmPostMessageBody, SwarmRun, SwarmRunSnapshot, SwarmRunStatus, SwarmScreenLease, SwarmSteerBody, SwarmTime, SwarmTranscriptReply, SwarmWaitingOn,
} from "@hermes/protocol";
import { approvalNeedsHold, parseTeamChoice, type TeamChoice } from "@hermes/protocol";
import { describeTool, isInternalTool } from "./activity";

/**
 * One step a member took (a `subagent.tool`), newest last. §14.3: `callId` pairs it with its `subagent.tool_done`, which
 * sets `done`, `isError`, `result` (≤ 1 KB preview) and `durationMs`.
 */
export interface SwarmStep {
  name: string; args: Record<string, unknown> | null; preview: string | null; at: number;
  callId?: string | null; done?: boolean; isError?: boolean; result?: string | null; durationMs?: number | null;
  /** When its result reached this screen (ms, this device's clock, like `at`). Tells two steps of one batch (the next
   * one started before this one's result came) from two replies in a row, whatever the stream's delay was. */
  endAt?: number;
}
export interface UiSwarmMember {
  id: string;
  runId: string;
  kind: SwarmMemberKind;
  parentId: string | null;
  sessionId: string | null;
  goal: string;
  node: string | null;
  status: SwarmMemberStatus;
  /** 0 = a child of the root chat, 1 = a helper's helper. */
  depth: number;
  model: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  toolCount: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  summary: string | null;
  result: unknown;
  resultRef: string | null;
  boardItem: string | null;
  /** The named model option it runs on (`smart` | `fast`), null = unnamed (shown without a chip). */
  tier: string | null;
  /** The last steps (at most STEP_KEEP), newest last; a snapshot's `current_tool` seeds one. */
  steps: SwarmStep[];
  /** Order it was first seen (task_index when known): rows keep a stable order. */
  order: number;
  /** §14.3: what a waiting (or queued) member waits for; null while it works. */
  waitingOn: SwarmWaitingOn | null;
  /** §14.3: assistant text streaming right now (`subagent.text` while a screen watches it); "" when none. */
  liveText: string;
  /** §14.3 where `liveText` sits, from an instance that sends positions (`gen`/`at`); absent for an older one. */
  livePos?: SwarmLivePos | null;
}
/** One run of a generation's chars: `[at, at + text.length)`. */
export interface LiveRun { at: number; text: string }
/**
 * §14.3 positions of a member's live text. `liveText` is the chars `[start, start + liveText.length)` of generation
 * `gen` (null: nothing streams now). Deltas past a gap go to `tail` (contiguous among themselves) until a transcript read
 * bridges the two. `closed`: the newest generation a tool call ended (at `closedAt`, ms, this device), or a newer
 * generation did: its text is persisted (in the transcript), its late deltas are dropped. `gaps` counts the deltas that
 * could not be placed (a gap, `dropped`, a generation whose start never came): an open chat re-reads when it grows.
 */
export interface SwarmLivePos { gen: number | null; start: number; tail: LiveRun | null; closed: number | null; closedAt: number; gaps: number }
/** A helper's open approval ask as the store keeps it: the wire row plus when this device first saw it. */
export type UiSwarmApproval = SwarmApproval & { at?: number; live?: boolean; /** When this device first saw it (ms; the live-ask grace runs from here). */ seenAt?: number; hold?: boolean; choices?: string[] };
/** How an ask ended: from `approval.responded` / `approval.expired`, `swarm.ask.done`, or gone from a snapshot. */
export interface ResolvedAsk { state: SwarmAskOutcome | "elsewhere"; choice?: string | null; via?: string | null; at: number }
export interface SwarmNotice { level: "info" | "warn"; text: string; at: number; runId: string | null }
export interface UiSwarmRun {
  id: string;
  rootSessionId: string | null;
  title: string;
  status: SwarmRunStatus;
  createdAt: number | null;
  updatedAt: number | null;
  finishedAt: number | null;
  budgetUsd: number | null;
  spentUsd: number;
  membersCount: number;
  callId: string | null;
  /** Smart team / Full team as chosen for this run (null: never asked: Pro, an organization, or no gate). */
  choice: TeamChoice | null;
  members: Record<string, UiSwarmMember>;
  board: Record<string, SwarmBoardItem>;
  /** Mail, by id ascending, no duplicates. */
  messages: SwarmMessage[];
  notices: SwarmNotice[];
  /**
   * Helpers' approval asks still waiting: THE one list every view reads (§14.1). Fed by live `approval.request` events
   * with `swarm{}`, account `swarm.ask` events and snapshots; answered with `client.swarm.approve` (any view) or the live
   * chat route. Settled asks move to `resolved`.
   */
  approvals: UiSwarmApproval[];
  /** Asks settled since this chat opened, by request id (the last RESOLVED_KEEP): cards show how it ended. */
  resolved: Record<string, ResolvedAsk>;
  /** A snapshot was merged (the full board/members are known, not only what streamed). */
  loaded: boolean;
}
export interface SwarmState {
  runs: Record<string, UiSwarmRun>;
  /** Screen lease per computer (node name or id as the event says it). */
  screens: Record<string, SwarmScreenLease & { node: string }>;
  /** Notices that name no run (session_watch, resume). */
  notices: SwarmNotice[];
}

export const STEP_KEEP = 40;
const NOTICE_KEEP = 20;
const RESOLVED_KEEP = 50;
/** Live text kept per member (the tail of what it is writing right now). */
const LIVE_TEXT_KEEP = 8000;
const keepLive = (t: string) => (t.length > LIVE_TEXT_KEEP ? t.slice(-LIVE_TEXT_KEEP) : t);
/** A live ask a snapshot does not list yet is kept this long (the emit / GET race), then the snapshot wins. */
export const LIVE_ASK_GRACE_MS = 3000;

export const emptySwarm = (): SwarmState => ({ runs: {}, screens: {}, notices: [] });

const TERMINAL_MEMBER = new Set<SwarmMemberStatus>(["done", "failed", "stopped", "interrupted"]);
const TERMINAL_RUN = new Set<SwarmRunStatus>(["done", "failed", "stopped", "interrupted"]);
export const isMemberActive = (s: SwarmMemberStatus) => !TERMINAL_MEMBER.has(s);
export const isSwarmRunActive = (s: SwarmRunStatus) => !TERMINAL_RUN.has(s);

/** Epoch seconds, ms or ISO → ms. */
export function swarmMs(t: SwarmTime | null | undefined): number | null {
  if (typeof t === "number" && Number.isFinite(t)) return t < 1e12 ? Math.round(t * 1000) : t;
  if (typeof t === "string" && t) { const n = Number(t); if (Number.isFinite(n)) return swarmMs(n); const p = Date.parse(t); return Number.isNaN(p) ? null : p; }
  return null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

const MEMBER_STATUS = new Set<string>(["queued", "running", "waiting", "done", "failed", "stopped", "interrupted"]);
const RUN_STATUS = new Set<string>(["running", "waiting", "done", "failed", "stopped", "interrupted"]);
/** Upstream's subagent.complete statuses ("completed", "error", "timeout", "interrupted", ...) → ours. */
export function memberStatusOf(s: unknown, fallback: SwarmMemberStatus): SwarmMemberStatus {
  const v = typeof s === "string" ? s.toLowerCase() : "";
  if (MEMBER_STATUS.has(v)) return v as SwarmMemberStatus;
  if (v === "completed" || v === "complete" || v === "success" || v === "ok" || v === "partial") return "done";
  if (v === "error" || v === "timeout" || v === "timed_out" || v === "blocked") return "failed";
  if (v === "cancelled" || v === "canceled" || v === "killed") return "stopped";
  if (v === "pending") return "queued";
  return fallback;
}
const runStatusOf = (s: unknown, fallback: SwarmRunStatus): SwarmRunStatus => (typeof s === "string" && RUN_STATUS.has(s) ? (s as SwarmRunStatus) : fallback);

/** Status precedence: a finished member never goes back to running from a late or replayed event. */
function nextMemberStatus(cur: SwarmMemberStatus, incoming: SwarmMemberStatus, authoritative = false): SwarmMemberStatus {
  if (authoritative) return incoming;
  if (TERMINAL_MEMBER.has(cur) && !TERMINAL_MEMBER.has(incoming)) return cur;
  return incoming;
}

function newRun(id: string): UiSwarmRun {
  return {
    id, rootSessionId: null, title: "", status: "running", createdAt: null, updatedAt: null, finishedAt: null, budgetUsd: null, spentUsd: 0,
    membersCount: 0, callId: null, choice: null, members: {}, board: {}, messages: [], notices: [], approvals: [], resolved: {}, loaded: false,
  };
}
function newMember(runId: string, id: string, order: number): UiSwarmMember {
  return {
    id, runId, kind: "child", parentId: null, sessionId: null, goal: "", node: null, status: "queued", depth: 0, model: null,
    startedAt: null, finishedAt: null, toolCount: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, summary: null, result: null,
    resultRef: null, boardItem: null, tier: null, steps: [], order, waitingOn: null, liveText: "",
  };
}

/**
 * The swarm run id an event names: `swarm_run_id` (contract as landed). `run_id` on stream payloads is the API (chat)
 * run; only a `run_id` in the swarm id format (`run_<12 hex>`) is read as a swarm run, for a server that has not moved yet.
 */
export function swarmRunIdOf(r: Record<string, unknown>): string | null {
  const own = str(r.swarm_run_id);
  if (own) return own;
  const rid = str(r.run_id);
  return rid && SWARM_RUN_ID.test(rid) ? rid : null;
}
const SWARM_RUN_ID = /^run_[0-9a-f]{12}$/;
/** Run id of a subagent event: its swarm run, else one synthetic run per delegation (older instances), else one per chat. */
export function runIdOf(r: Record<string, unknown>): string {
  return swarmRunIdOf(r) ?? (str(r.delegation_id) ? `d_${r.delegation_id}` : "run_live");
}
/** Member id of a subagent event: `member_id`, upstream `subagent_id`, else the task index within the delegation. */
export function memberIdOf(r: Record<string, unknown>): string {
  return str(r.member_id) ?? str(r.subagent_id) ?? `task_${num(r.task_index) ?? 0}`;
}

const withRun = (s: SwarmState, id: string, f: (r: UiSwarmRun) => UiSwarmRun, g?: (r: UiSwarmRun) => UiSwarmRun): SwarmState => {
  const cur = s.runs[id] ?? newRun(id);
  const next = g ? g(f(cur)) : f(cur);
  return next === cur && s.runs[id] ? s : { ...s, runs: { ...s.runs, [id]: next } };
};
const withMember = (r: UiSwarmRun, id: string, f: (m: UiSwarmMember) => UiSwarmMember): UiSwarmRun => {
  const cur = r.members[id] ?? newMember(r.id, id, Object.keys(r.members).length);
  const next = f(cur);
  if (next === cur && r.members[id]) return r;
  const members = { ...r.members, [id]: next };
  return { ...r, members, membersCount: Math.max(r.membersCount, countChildren(members)) };
};
const countChildren = (ms: Record<string, UiSwarmMember>) => Object.values(ms).filter((m) => m.kind !== "root").length;

/** Fields every subagent.* event may carry, applied without regressing what is known. */
function memberFields(m: UiSwarmMember, r: Record<string, unknown>): UiSwarmMember {
  const goal = str(r.goal);
  const parent = r.parent_id === null ? null : str(r.parent_id);
  const depth = num(r.depth);
  const idx = num(r.task_index);
  return {
    ...m,
    ...(goal && !m.goal ? { goal } : {}),
    ...(parent !== null && !m.parentId ? { parentId: parent } : {}),
    ...(str(r.child_session_id) ? { sessionId: str(r.child_session_id) } : {}),
    ...(str(r.node) ? { node: str(r.node) } : {}),
    ...(str(r.board_item) ? { boardItem: str(r.board_item) } : {}),
    ...(str(r.model) ? { model: str(r.model) } : {}),
    // Upstream depth counts from 1 for the root's own children; ours counts nesting from 0.
    ...(depth !== null ? { depth: Math.max(0, depth - 1) } : {}),
    ...(idx !== null ? { order: idx } : {}),
  };
}

/* ---------------- §14.3 live text by position ---------------- */

const nonNeg = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
const runEnd = (r: LiveRun) => r.at + r.text.length;

/**
 * Runs of one generation joined by position: sorted, and two runs that touch or overlap become one (their shared chars
 * are the same text, so nothing is doubled). Empty runs are left out.
 */
export function joinRuns(runs: ReadonlyArray<LiveRun | null | undefined>): LiveRun[] {
  const sorted = runs.filter((r): r is LiveRun => !!r && !!r.text).sort((a, b) => a.at - b.at || b.text.length - a.text.length);
  const out: LiveRun[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (!last || r.at > runEnd(last)) { out.push(r); continue; }
    const end = runEnd(last);
    if (runEnd(r) > end) out[out.length - 1] = { at: last.at, text: last.text + r.text.slice(end - r.at) };
  }
  return out;
}

/**
 * How long after a tool call ended a generation its deltas still count as late (flushed before the tool event, delivered
 * after it). The gateway sends a member's pending text before its tool event, so a late one trails by the two paths'
 * skew. A delta of that generation after this is not late: the tool event was (it ended the text after it): it streams.
 */
export const LIVE_LATE_MS = 1000;

/** A tool call (or the end) ends the text being written: it is persisted now, its late deltas are dropped. */
function closeLive(p: SwarmLivePos, now: number): SwarmLivePos {
  if (p.gen === null && !p.tail) return p;
  return { gen: null, start: 0, tail: null, closed: p.gen === null ? p.closed : Math.max(p.closed ?? p.gen, p.gen), closedAt: now, gaps: p.gaps };
}

/** One positioned `subagent.text`: chars `[at, at + delta.length)` of generation `gen`; `now`: when it came (ms). */
export interface LiveDelta { gen: number; at: number; delta: string; dropped?: boolean; now?: number }

/**
 * Places one positioned `subagent.text` delta into the live text (docs/SWARM.md §14.3): an older or closed generation is
 * dropped (it is in the transcript); the same generation appends only the chars it does not have (nothing doubled), and
 * past a gap goes to `tail` and asks for a re-read; a newer generation starts over (from 0; else it asks for a re-read).
 * `dropped` asks for a re-read too. A delta of the generation a tool call closed that comes after LIVE_LATE_MS opens it
 * again (from its position, with a re-read): that tool event came late. Null = nothing changed.
 */
export function placeLive(text: string, pos: SwarmLivePos | null | undefined, d: LiveDelta): { text: string; pos: SwarmLivePos } | null {
  const { gen, at, delta } = d;
  const p: SwarmLivePos = pos ?? { gen: null, start: 0, tail: null, closed: null, closedAt: 0, gaps: 0 };
  const gaps = p.gaps + (d.dropped ? 1 : 0);
  const late = p.closed !== null && (gen < p.closed || (gen === p.closed && (d.now ?? Date.now()) - p.closedAt <= LIVE_LATE_MS));
  if (late || (p.gen !== null && gen < p.gen)) return d.dropped ? { text, pos: { ...p, gaps } } : null;
  if (p.gen !== gen) {
    // A newer generation: the old text was persisted (it is in the transcript now). The generation a late tool event
    // closed opens again (it is the one being written).
    const closed = p.gen !== null ? Math.max(p.closed ?? p.gen, p.gen) : p.closed !== null && p.closed >= gen ? null : p.closed;
    const t = keepLive(delta);
    return { text: t, pos: { gen, start: at + delta.length - t.length, tail: null, closed, closedAt: p.closedAt, gaps: gaps + (at > 0 ? 1 : 0) } };
  }
  const main: LiveRun = { at: p.start, text };
  if (at + delta.length <= p.start) return d.dropped ? { text, pos: { ...p, gaps } } : null;   // chars it had (trimmed)
  const before = p.tail ? 2 : 1;
  const runs = joinRuns([main, p.tail, { at, text: delta }]);
  const head = keepRun(runs[0]!);
  const tail = runs.length > 1 ? keepRun(runs[runs.length - 1]!) : null;
  const next: SwarmLivePos = { ...p, gen, start: head.at, tail, gaps: gaps + (runs.length > before ? 1 : 0) };
  const kept = head.text;
  if (kept === text && next.start === p.start && sameRun(next.tail, p.tail) && next.gaps === p.gaps) return null;
  return { text: kept, pos: next };
}
/** A run cut to its newest LIVE_TEXT_KEEP chars. */
const keepRun = (r: LiveRun): LiveRun => (r.text.length > LIVE_TEXT_KEEP ? { at: runEnd(r) - LIVE_TEXT_KEEP, text: r.text.slice(-LIVE_TEXT_KEEP) } : r);
const sameRun = (a: LiveRun | null, b: LiveRun | null) => (a === null ? b === null : !!b && a.at === b.at && a.text === b.text);

/**
 * Folds one stream event into the swarm state. `type` is the event name, `raw` its payload. Unknown events and
 * events that change nothing return the same state object (cheap to call on every chat event).
 */
export function applySwarmEvent(s: SwarmState, type: string, raw: unknown, now = Date.now()): SwarmState {
  const r = obj(raw);
  switch (type) {
    case "subagent.start": {
      const runId = runIdOf(r), mid = memberIdOf(r);
      return withRun(s, runId, (run) => {
        const at = swarmMs(r.started_at as SwarmTime) ?? now;
        const next = withMember(run, mid, (m) => ({
          ...memberFields(m, r), status: nextMemberStatus(m.status, "running"), startedAt: m.startedAt ?? at,
        }));
        return { ...next, createdAt: next.createdAt ?? at, status: isSwarmRunActive(next.status) ? next.status : next.status === "interrupted" ? "running" : next.status };
      });
    }
    case "subagent.tool": {
      const name = str(r.tool_name) ?? "tool";
      if (isInternalTool(name)) return s;
      const runId = runIdOf(r), mid = memberIdOf(r);
      const args = r.args && typeof r.args === "object" ? (r.args as Record<string, unknown>) : null;
      const callId = str(r.tool_call_id);
      const step: SwarmStep = { name, args, preview: str(r.preview), at: now, ...(callId ? { callId } : {}) };
      return withRun(s, runId, (run) => withMember(run, mid, (m) => {
        const base = memberFields(m, r);
        // A replayed step (the same call id, or the same tool, args, preview as the newest) is not counted again.
        const last = m.steps[m.steps.length - 1];
        const dup = callId ? m.steps.some((x) => x.callId === callId)
          : !!last && last.name === step.name && last.preview === step.preview && JSON.stringify(last.args) === JSON.stringify(step.args);
        const steps = dup ? m.steps : [...m.steps, step].slice(-STEP_KEEP);
        const toolCount = Math.max(num(r.tool_count) ?? 0, dup ? m.toolCount : m.toolCount + 1);
        // A tool starting ends the text it was writing (that text is in the transcript now; its late deltas are dropped).
        const live = dup ? {} : { liveText: "", ...(m.livePos ? { livePos: closeLive(m.livePos, now) } : {}) };
        return { ...base, steps, toolCount, ...live, status: nextMemberStatus(m.status, m.status === "queued" ? "running" : m.status), startedAt: m.startedAt ?? now };
      }));
    }
    case "subagent.tool_done": {
      // §14.3: pairs the result with its start by tool_call_id (else the newest unfinished step of that tool).
      const name = str(r.tool_name) ?? "tool";
      if (isInternalTool(name)) return s;
      const runId = runIdOf(r), mid = memberIdOf(r);
      const callId = str(r.tool_call_id);
      const done = { done: true, isError: r.is_error === true, result: str(r.preview), durationMs: num(r.duration_ms), endAt: now };
      return withRun(s, runId, (run) => withMember(run, mid, (m) => {
        let i = -1;
        for (let k = m.steps.length - 1; k >= 0; k--) {
          const x = m.steps[k]!;
          if (callId ? x.callId === callId : x.name === name && !x.done) { i = k; break; }
        }
        if (i >= 0 && m.steps[i]!.done) return m;   // a replay
        const steps = i >= 0
          ? m.steps.map((x, k) => (k === i ? { ...x, ...done } : x))
          // The start came before this screen listened: keep the finished step anyway.
          : [...m.steps, { name, args: null, preview: null, at: now, ...(callId ? { callId } : {}), ...done }].slice(-STEP_KEEP);
        return { ...memberFields(m, r), steps };
      }));
    }
    case "subagent.text": {
      // §14.3: batched deltas while a screen watches this member; never journaled, so never replayed.
      const delta = typeof r.delta === "string" ? r.delta : "";
      if (!delta) return s;
      const runId = runIdOf(r), mid = memberIdOf(r);
      const gen = nonNeg(r.gen), at = nonNeg(r.at);
      return withRun(s, runId, (run) => withMember(run, mid, (m) => {
        if (!isMemberActive(m.status)) return m;
        // An older instance (no positions): appended as it comes.
        if (gen === null || at === null) return { ...memberFields(m, r), liveText: keepLive(m.liveText + delta), ...(m.livePos ? { livePos: null } : {}) };
        const next = placeLive(m.liveText, m.livePos, { gen, at, delta, dropped: r.dropped === true, now });
        return next ? { ...memberFields(m, r), liveText: next.text, livePos: next.pos } : m;
      }));
    }
    case "subagent.complete": {
      const runId = runIdOf(r), mid = memberIdOf(r);
      return withRun(s, runId, (run) => withMember(run, mid, (m) => {
        const base = memberFields(m, r);
        const dur = num(r.duration_seconds);
        const finishedAt = m.finishedAt ?? (m.startedAt && dur !== null ? m.startedAt + dur * 1000 : now);
        // Upstream reports a helper the person stopped as "interrupted"; once the swarm said "stopped" it stays stopped.
        const ended = memberStatusOf(r.status, "done");
        return {
          ...base,
          status: m.status === "stopped" && ended === "interrupted" ? "stopped" : ended,
          finishedAt,
          startedAt: m.startedAt ?? (dur !== null ? finishedAt - dur * 1000 : null),
          summary: str(r.summary) ?? m.summary,
          costUsd: num(r.cost_usd) ?? m.costUsd,
          inputTokens: num(r.input_tokens) ?? m.inputTokens,
          outputTokens: num(r.output_tokens) ?? m.outputTokens,
          toolCount: Math.max(m.toolCount, num(r.tool_count) ?? 0),
          liveText: "",
          ...(m.livePos ? { livePos: closeLive(m.livePos, now) } : {}),
          waitingOn: null,
        };
      }));
    }
    case "swarm.run": {
      const runId = swarmRunIdOf(r);
      if (!runId) return s;
      return withRun(s, runId, (run) => {
        const status = runStatusOf(r.status, run.status);
        return {
          ...run,
          title: str(r.title) ?? run.title,
          status,
          budgetUsd: r.budget_usd === null ? run.budgetUsd : num(r.budget_usd) ?? run.budgetUsd,
          spentUsd: Math.max(run.spentUsd, num(r.spent_usd) ?? 0),
          membersCount: Math.max(run.membersCount, num(r.members_count) ?? 0),
          createdAt: run.createdAt ?? swarmMs(r.created_at as SwarmTime) ?? now,
          updatedAt: now,
          finishedAt: TERMINAL_RUN.has(status) ? run.finishedAt ?? now : null,
          callId: run.callId ?? str(r.call_id),
          choice: parseTeamChoice(r) ?? run.choice,
          rootSessionId: run.rootSessionId ?? str(r.root_session_id),
        };
      }, (run) => {
        // `member` (optional): the member that changed, so a status/cost change shows without a GET.
        const m = obj(r.member);
        const mid = str(m.id);
        if (!mid || m.kind === "root") return run;
        return withMember(run, mid, (cur) => ({
          ...cur,
          ...(m.kind === "child" || m.kind === "session" || m.kind === "teammate" ? { kind: m.kind } : {}),
          goal: cur.goal || str(m.goal) || "",
          node: str(m.node) ?? cur.node,
          parentId: cur.parentId ?? (str(m.parent_id) && m.parent_id !== "root" ? str(m.parent_id) : null),
          boardItem: str(m.board_item) ?? cur.boardItem,
          tier: str(m.tier) ?? cur.tier,
          ...(num(m.depth) !== null ? { depth: Math.max(0, num(m.depth)! - 1) } : {}),
          status: nextMemberStatus(cur.status, memberStatusOf(m.status, cur.status)),
          costUsd: Math.max(cur.costUsd, num(m.cost_usd) ?? 0),
          inputTokens: Math.max(cur.inputTokens, num(m.input_tokens) ?? 0),
          outputTokens: Math.max(cur.outputTokens, num(m.output_tokens) ?? 0),
          startedAt: cur.startedAt ?? now,
          // §14.3: present (an object or null) = the current truth; absent = unchanged.
          ...("waiting_on" in m ? { waitingOn: waitingOf(m.waiting_on) } : {}),
          ...(str(m.step) && isMemberActive(cur.status) ? { steps: stepFromRunEvent(cur.steps, str(m.step)!, now) } : {}),
        }));
      });
    }
    case "swarm.board": {
      const runId = swarmRunIdOf(r);
      const item = obj(r.item);
      if (!runId || !str(item.id)) return s;
      return withRun(s, runId, (run) => mergeBoard(run, [item as unknown as SwarmBoardItem]));
    }
    case "swarm.message": {
      const runId = swarmRunIdOf(r);
      const msg = normalizeMessage(r.message);
      if (!runId || !msg) return s;
      return withRun(s, runId, (run) => mergeMessages(run, [msg]));
    }
    case "swarm.screen": {
      const node = str(r.node);
      if (!node) return s;
      const holder = str(r.holder);
      const cur = s.screens[node];
      if (!holder) {
        if (!cur) return s;
        const { [node]: _gone, ...rest } = s.screens;
        return { ...s, screens: rest };
      }
      if (cur && cur.holder === holder && cur.holder_goal === str(r.holder_goal)) return s;
      return { ...s, screens: { ...s.screens, [node]: { node, holder, holder_goal: str(r.holder_goal), since: (r.since as SwarmTime) ?? now / 1000 } } };
    }
    case "swarm.notice": {
      const text = str(r.text);
      if (!text) return s;
      // What Auto let a helper run is no event for the person (one place per thing: the helper's own step shows it).
      if (/: allowed by Auto\.$/.test(text)) return s;
      const runId = swarmRunIdOf(r);
      const at = swarmMs(r.at as SwarmTime) ?? now;
      const n: SwarmNotice = { level: r.level === "warn" ? "warn" : "info", text, at, runId };
      const same = (x: SwarmNotice) => x.text === n.text && Math.abs(x.at - n.at) < 5000;
      if (runId) {
        return withRun(s, runId, (run) => (run.notices.some(same) ? run : { ...run, notices: [...run.notices, n].slice(-NOTICE_KEEP) }));
      }
      return s.notices.some(same) ? s : { ...s, notices: [...s.notices, n].slice(-NOTICE_KEEP) };
    }
    case "approval.request": {
      // A helper's ask (§4/§14.1): `swarm{}` names who asks; the root turn's own asks are not swarm state.
      const a = approvalFromRequest(r, now);
      if (!a) return s;
      return withRun(s, a.swarm_run_id!, (run) => upsertApproval(run, a));
    }
    case "approval.responded":
    case "approval.expired": {
      const rid = str(r.request_id);
      if (!rid) return s;
      const c = str(r.choice);
      const state: ResolvedAsk["state"] = type === "approval.expired" ? "expired" : c === "deny" ? "denied" : "allowed";
      return resolveAsk(s, rid, { state, choice: c, via: str(r.via), at: now }, swarmRunIdOf(obj(r.swarm)) ?? str(obj(r.swarm).run_id));
    }
    default:
      return s;
  }
}

/* ---------------- §14 helper asks: one list per run ---------------- */

/** The approval-event types the swarm store folds besides SWARM_EVENT_TYPES (only those carrying `swarm{}` matter). */
export const SWARM_APPROVAL_EVENT_TYPES = ["approval.request", "approval.responded", "approval.expired"] as const;
export const isSwarmApprovalEvent = (t: string): boolean => (SWARM_APPROVAL_EVENT_TYPES as readonly string[]).includes(t);

function waitingOf(v: unknown): SwarmWaitingOn | null {
  const w = obj(v);
  const kind = str(w.kind);
  if (!kind) return null;
  return { kind: kind as SwarmWaitingOn["kind"], detail: str(w.detail), until: (w.until as SwarmTime | null | undefined) ?? null };
}
/** The argument keys the instance's step label takes its detail from (delegation_ext.STEP_ARGS), first match wins. */
const STEP_ARG_KEYS = ["command", "query", "url", "action", "path", "goal", "text", "to", "question", "name"] as const;
/**
 * `swarm.run.member.step` as a step. The instance writes `<tool>: <detail>` for a tool ("terminal: rm -rf ./dist") and
 * plain words otherwise ("Starting", "Waiting for a free slot (…)"). A tool label becomes that tool with the detail as
 * its argument, so it reads like any tool row ("Running a command · rm -rf ./dist"); plain words stay a label as they are.
 */
export function parseRunStep(label: string, at: number): SwarmStep {
  const m = /^([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*):\s+([\s\S]+)$/.exec(label.trim());
  if (!m) return { name: label, args: null, preview: label, at };
  const detail = m[2]!.trim();
  return { name: m[1]!, args: Object.fromEntries(STEP_ARG_KEYS.map((k) => [k, detail])), preview: detail, at };
}
/** A step that is plain words (no tool behind it): parseRunStep keeps them as name = preview; tool names hold no spaces. */
const isPlainStep = (s: Pick<SwarmStep, "name" | "args" | "preview">) => !s.args && (s.preview === s.name || /\s/.test(s.name.trim()));

/** `swarm.run.member.step` seeds the step line when no `subagent.tool` came (remote helpers, a quiet tab). */
function stepFromRunEvent(steps: SwarmStep[], label: string, now: number): SwarmStep[] {
  const last = steps[steps.length - 1];
  const step = parseRunStep(label, now);
  if (last && (last.preview === label || last.name === label || (last.name === step.name && last.preview === step.preview))) return steps;
  if (last && now - last.at < 1500) return steps;   // a subagent.tool just said it better
  return [...steps, step].slice(-STEP_KEEP);
}
function pathOf(v: unknown): SwarmPathStep[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.map(obj).filter((x) => str(x.member_id)).map((x) => ({ member_id: str(x.member_id)!, goal: str(x.goal) ?? "", node: str(x.node) }));
  return out.length ? out : undefined;
}
/** `approval.request` with `swarm{}` → the store's row (the same fields a snapshot's `approvals[]` row has). */
function approvalFromRequest(r: Record<string, unknown>, now: number): UiSwarmApproval | null {
  const sw = obj(r.swarm);
  const runId = str(sw.run_id) ?? str(sw.swarm_run_id);
  const rid = str(r.request_id);
  if (!runId || !rid || !str(sw.member_id)) return null;
  const path = pathOf(sw.path);
  return withHold({
    request_id: rid,
    command: typeof r.command === "string" ? r.command : "",
    description: typeof r.description === "string" ? r.description.replace(/^Helper “[^”]*”(?: on [^:]+)?:\s*/, "") : "",
    member_id: str(sw.member_id)!,
    goal: str(sw.goal) ?? "",
    node: str(sw.node),
    swarm_run_id: runId,
    child_session_id: str(sw.child_session_id),
    ...(path ? { path } : {}),
    ...(num(sw.depth) !== null ? { depth: num(sw.depth)! } : {}),
    ...(sw.parent_id !== undefined ? { parent_id: str(sw.parent_id) } : {}),
    chat_run_id: str(r.run_id) && !SWARM_RUN_ID.test(str(r.run_id)!) ? str(r.run_id) : null,
    generation: num(r.execution_generation),
    ...(typeof r.sensitive === "boolean" ? { sensitive: r.sensitive } : {}),
    ...(typeof r.hold === "boolean" ? { hold: r.hold } : {}),
    ...(r.what && typeof r.what === "object" ? { what: r.what as never } : typeof r.what === "string" ? { what: r.what } : {}),
    ...(r.timer_ends_at !== undefined ? { timer_ends_at: (r.timer_ends_at as SwarmTime | null) ?? null } : {}),
    ...(Array.isArray(r.choices) ? { choices: r.choices } : {}),
    at: now,
    seenAt: now,
    live: true,
  });
}
/**
 * The hold + biometric control (protocol approvalNeedsHold) for a copy of an ask that does not say (a `swarm.ask`, a
 * `GET asks` row, a snapshot row): worked out from its command and description as the gateway does, so a destructive
 * delete outside the workspace asks for Face ID / Touch ID / Hello however the card reached this screen.
 */
export function withHold<T extends { hold?: unknown; kind?: unknown; command?: unknown; description?: unknown }>(a: T): T & { hold?: boolean } {
  type Out = T & { hold?: boolean };
  if (typeof a.hold === "boolean") return a as Out;
  const hold = approvalNeedsHold({
    kind: typeof a.kind === "string" ? a.kind : "deletion",
    command: typeof a.command === "string" ? a.command : null,
    description: typeof a.description === "string" ? a.description : null,
  });
  return (hold ? { ...a, hold: true } : a) as Out;
}
/**
 * A newer copy's field replaces the stored one when it says something: undefined / null mean "not in this copy", except
 * `timer_ends_at`, where an explicit null is news ("no clock counts now": nobody sees it, the timer is off, a floor).
 */
const keepField = (k: string, v: unknown) => v !== undefined && (v !== null || k === "timer_ends_at");
/** Adds or refreshes one open ask (a newer copy fills in what an older one lacked). A settled ask never comes back. */
function upsertApproval(run: UiSwarmRun, a: UiSwarmApproval): UiSwarmRun {
  const done = run.resolved[a.request_id];
  if (done && done.state !== "elsewhere") return run;
  if (done) {
    // "Answered on another screen" was only inferred (a snapshot without it); a live copy says it is open after all.
    const { [a.request_id]: _gone, ...rest } = run.resolved;
    run = { ...run, resolved: rest };
  }
  const i = run.approvals.findIndex((x) => x.request_id === a.request_id);
  if (i < 0) return { ...run, approvals: [...run.approvals, a] };
  const cur = run.approvals[i]!;
  const merged: UiSwarmApproval = { ...cur, ...Object.fromEntries(Object.entries(a).filter(([k, v]) => keepField(k, v) && v !== "")), at: cur.at ?? a.at };
  if (JSON.stringify(merged) === JSON.stringify(cur)) return run;
  return { ...run, approvals: run.approvals.map((x, k) => (k === i ? merged : x)) };
}
function keepResolved(m: Record<string, ResolvedAsk>): Record<string, ResolvedAsk> {
  const ks = Object.keys(m);
  if (ks.length <= RESOLVED_KEEP) return m;
  return Object.fromEntries(Object.entries(m).sort((a, b) => a[1].at - b[1].at).slice(-RESOLVED_KEEP));
}
/** Settles `requestId` wherever it is open (or on `hintRun` when no run lists it yet, so a late `swarm.ask` stays closed). */
function resolveAsk(s: SwarmState, requestId: string, how: ResolvedAsk, hintRun?: string | null): SwarmState {
  let runs = s.runs;
  let hit = false;
  for (const run of Object.values(s.runs)) {
    if (!run.approvals.some((a) => a.request_id === requestId)) continue;
    hit = true;
    runs = { ...runs, [run.id]: { ...run, approvals: run.approvals.filter((a) => a.request_id !== requestId), resolved: keepResolved({ ...run.resolved, [requestId]: how }) } };
  }
  if (!hit && hintRun && s.runs[hintRun] && !s.runs[hintRun]!.resolved[requestId]) {
    const run = s.runs[hintRun]!;
    runs = { ...runs, [hintRun]: { ...run, resolved: keepResolved({ ...run.resolved, [requestId]: how }) } };
  }
  return runs === s.runs ? s : { ...s, runs };
}

/** §14.2 account event `swarm.ask` (and `GET asks` rows): a helper's open approval or question in this chat. */
export function applySwarmAsk(s: SwarmState, ask: SwarmAsk, now = Date.now()): SwarmState {
  const runId = str(ask?.swarm_run_id);
  const mid = str(ask?.member_id);
  const rid = str(ask?.request_id);
  if (!runId || !mid || !rid) return s;
  const path = pathOf(ask.path);
  const last = path?.[path.length - 1];
  // The asker may not be known yet (an ask that raced its member's events): seed it from the path.
  let next = withRun(s, runId, (run) => (run.members[mid] ? run : withMember(run, mid, (m) => ({
    ...m, goal: str(ask.goal) ?? last?.goal ?? "", node: str(ask.node) ?? last?.node ?? null, status: "waiting",
    parentId: path && path.length > 1 ? path[path.length - 2]!.member_id : null, depth: path ? Math.max(0, path.length - 1) : 0,
  }))));
  if (ask.kind === "question") {
    const id = num(ask.message_id);
    if (id === null) return next;
    const msg: SwarmMessage = {
      id, run_id: runId, from_id: mid, to_id: "user", kind: "question", body: String(ask.description ?? ask.what ?? ""),
      ref: null, created_at: ask.at ?? now / 1000, read_at: null, reply_to: null,
      ...(Array.isArray(ask.options) ? { options: ask.options.filter((o): o is string => typeof o === "string" && !!o) } : {}),
    };
    return withRun(next, runId, (run) => mergeMessages(run, [msg]));
  }
  const a: UiSwarmApproval = {
    request_id: rid, command: String(ask.command ?? ""), description: String(ask.description ?? ""), member_id: mid, goal: str(ask.goal) ?? last?.goal ?? "",
    node: str(ask.node) ?? last?.node ?? null, swarm_run_id: runId, ...(path ? { path, depth: Math.max(0, path.length - 1) } : {}),
    chat_run_id: str(ask.chat_run_id), ...(typeof ask.sensitive === "boolean" ? { sensitive: ask.sensitive } : {}),
    ...(ask.what !== undefined ? { what: ask.what } : {}), ...(ask.timer_ends_at !== undefined ? { timer_ends_at: ask.timer_ends_at ?? null } : {}),
    // What the gateway offers: without it the card would offer "Allow for this chat" on an ask limited to once / deny.
    ...(Array.isArray(ask.choices) ? { choices: ask.choices.filter((c): c is string => typeof c === "string") } : {}),
    ...(num(ask.generation) !== null ? { generation: num(ask.generation) } : {}), ...(str(ask.pattern_key) ? { pattern_key: str(ask.pattern_key)! } : {}),
    at: swarmMs(ask.at) ?? now, seenAt: now, live: true,
  };
  next = withRun(next, runId, (run) => upsertApproval(run, withHold(a)));
  return next;
}
/** §14.2 account event `swarm.ask.done`: that ask is settled everywhere (approvals leave the list; questions read). */
export function applySwarmAskDone(s: SwarmState, body: { requestId: string; outcome: SwarmAskOutcome; choice?: string | null; via?: string | null }, now = Date.now()): SwarmState {
  const rid = str(body?.requestId);
  if (!rid) return s;
  const next = resolveAsk(s, rid, { state: body.outcome, choice: body.choice ?? null, via: body.via ?? null, at: now });
  if (next !== s) return next;
  // A question's ask id: its message id (bare, or after the last ":").
  const qid = num(rid.split(":").pop());
  if (qid === null) return s;
  for (const run of Object.values(s.runs)) {
    const q = run.messages.find((m) => m.id === qid && m.kind === "question" && !m.read_at);
    if (q) return withRun(s, run.id, (r) => ({ ...r, messages: r.messages.map((m) => (m.id === qid ? { ...m, read_at: now / 1000 } : m)) }));
  }
  return s;
}
/** Where an open ask lives (its run), by request id. */
export function findApproval(s: SwarmState, requestId: string): { runId: string; approval: UiSwarmApproval } | null {
  for (const run of Object.values(s.runs)) {
    const a = run.approvals.find((x) => x.request_id === requestId);
    if (a) return { runId: run.id, approval: a };
  }
  return null;
}
/** How an ask ended, if this screen saw it end. */
export function resolvedAsk(s: SwarmState, requestId: string): ResolvedAsk | null {
  for (const run of Object.values(s.runs)) if (run.resolved[requestId]) return run.resolved[requestId]!;
  return null;
}

/**
 * A message as the instance sends it (`from`/`to`, choices in `meta.options`; protocol SwarmWireMessage) → the
 * client's SwarmMessage (`from_id`/`to_id`/`options`). Rows already in the client shape pass through. Null when it has no id.
 */
export function normalizeMessage(raw: unknown): SwarmMessage | null {
  const m = obj(raw);
  const id = num(m.id);
  if (id === null) return null;
  const meta = obj(m.meta);
  const opts = Array.isArray(m.options) ? m.options : Array.isArray(meta.options) ? meta.options : null;
  const kind = str(m.kind);
  return {
    id,
    ...(str(m.run_id) ?? str(m.swarm_run_id) ? { run_id: (str(m.run_id) ?? str(m.swarm_run_id))! } : {}),
    from_id: str(m.from_id) ?? str(m.from) ?? "",
    to_id: str(m.to_id) ?? str(m.to) ?? "",
    kind: (kind && ["text", "question", "answer", "steer", "system"].includes(kind) ? kind : "text") as SwarmMessage["kind"],
    body: typeof m.body === "string" ? m.body : String(m.body ?? ""),
    ref: str(m.ref),
    created_at: (m.created_at as SwarmTime) ?? 0,
    read_at: (m.read_at as SwarmTime | null | undefined) ?? null,
    reply_to: num(m.reply_to),
    ...(opts ? { options: opts.filter((o): o is string => typeof o === "string" && !!o) } : {}),
    ...(Object.keys(meta).length ? { meta: meta as SwarmMessage["meta"] } : {}),
  };
}

function mergeBoard(run: UiSwarmRun, items: SwarmBoardItem[]): UiSwarmRun {
  let board = run.board;
  for (const it of items) {
    const cur = board[it.id];
    const v = num(it.version) ?? 0;
    if (cur && (num(cur.version) ?? 0) > v) continue;   // a stale copy (out of order, or an old snapshot)
    if (cur && (num(cur.version) ?? 0) === v && cur.status === it.status && cur.owner === it.owner) continue;
    board = { ...board, [it.id]: { ...it, deps: Array.isArray(it.deps) ? it.deps.map(String) : [], version: v } };
  }
  return board === run.board ? run : { ...run, board };
}

/** Local (negative id, -Date.now()) messages sort after the real ones, in the order they were sent. */
const msgKey = (id: number) => (id < 0 ? 1e13 - id : id);

function mergeMessages(run: UiSwarmRun, msgs: SwarmMessage[]): UiSwarmRun {
  const have = new Map(run.messages.map((m) => [m.id, m]));
  let changed = false;
  for (const m of msgs) {
    const id = num(m.id);
    if (id === null) continue;
    const cur = have.get(id);
    // Same message again: only a read mark (or options) can be new.
    if (cur && (cur.read_at || !m.read_at)) continue;
    have.set(id, { ...cur, ...m, id });
    changed = true;
  }
  if (!changed) return run;
  // A question that an answer or an expiry note now replies to is read (the instance marks it so; no event says that).
  for (const m of have.values()) {
    if ((m.kind === "answer" || (m.kind === "system" && m.meta?.expired)) && typeof m.reply_to === "number") {
      const q = have.get(m.reply_to);
      if (q && q.kind === "question" && !q.read_at) have.set(q.id, { ...q, read_at: m.created_at || Date.now() / 1000 });
    }
  }
  // A message this device showed before its event came back (negative id) goes once the real one is in.
  const real = [...have.values()].filter((m) => m.id > 0);
  const echoed = (l: SwarmMessage) => real.some((m) => m.from_id === l.from_id && m.to_id === l.to_id && m.kind === l.kind && m.body === l.body);
  return { ...run, messages: [...have.values()].filter((m) => m.id > 0 || !echoed(m)).sort((a, b) => msgKey(a.id) - msgKey(b.id)) };
}

/** Merges a `GET runs/<id>` snapshot. Rows are authoritative for status/cost; live-only facts (steps) are kept. */
export function mergeSnapshot(s: SwarmState, snap: SwarmRunSnapshot): SwarmState {
  const sr = snap?.run;
  if (!sr?.id) return s;
  let next = withRun(s, sr.id, (run) => {
    const status = runStatusOf(sr.status, run.status);
    let out: UiSwarmRun = {
      ...run,
      rootSessionId: sr.root_session_id ?? run.rootSessionId,
      title: sr.title || run.title,
      status,
      createdAt: swarmMs(sr.created_at) ?? run.createdAt,
      finishedAt: TERMINAL_RUN.has(status) ? run.finishedAt ?? swarmMs(sr.finished_at ?? null) ?? swarmMs(sr.updated_at) : null,
      updatedAt: swarmMs(sr.updated_at) ?? run.updatedAt,
      budgetUsd: sr.budget_usd ?? run.budgetUsd,
      spentUsd: Math.max(run.spentUsd, num(sr.spent_usd) ?? 0),
      callId: sr.call_id ?? run.callId,
      choice: parseTeamChoice(sr) ?? run.choice,
      loaded: true,
    };
    for (const row of snap.members ?? []) out = withMember(out, row.id, (m) => memberFromRow(m, row));
    out = mergeBoard(out, snap.board ?? []);
    out = mergeMessages(out, (snap.messages ?? []).map(normalizeMessage).filter((m): m is SwarmMessage => !!m));
    // Notices kept on the run (they survive a reload); the live ones are deduped by text + time.
    for (const n of snap.notices ?? []) {
      const at = swarmMs(n.at) ?? Date.now();
      const nn: SwarmNotice = { level: n.level === "warn" ? "warn" : "info", text: String(n.text ?? ""), at, runId: sr.id };
      if (nn.text && !out.notices.some((x) => x.text === nn.text && Math.abs(x.at - nn.at) < 5000)) out = { ...out, notices: [...out.notices, nn].sort((a, b) => a.at - b.at).slice(-NOTICE_KEEP) };
    }
    // The snapshot's list is the truth for open approvals (an answered one is gone from it), except for a live ask
    // younger than LIVE_ASK_GRACE_MS (the emit / GET race) and a `stale` list (the gateway was slow: never a silent []).
    if (Array.isArray(snap.approvals)) out = mergeApprovals(out, snap.approvals);
    return out;
  });
  for (const [node, lease] of Object.entries(snap.screens ?? {})) {
    next = applySwarmEvent(next, "swarm.screen", { node, ...lease });
  }
  return next;
}

function mergeApprovals(run: UiSwarmRun, rows: SwarmApproval[], now = Date.now()): UiSwarmRun {
  const valid = rows.filter((a) => a && typeof a.request_id === "string" && a.request_id);
  let resolved = run.resolved;
  const reopen = (id: string) => { if (resolved[id]?.state === "elsewhere") { const { [id]: _x, ...rest } = resolved; resolved = rest; } };
  const fresh = valid.filter((a) => { reopen(a.request_id); return !resolved[a.request_id]; });
  const byId = new Map(run.approvals.map((a) => [a.request_id, a]));
  const listed = new Set(fresh.map((a) => a.request_id));
  // Snapshot rows keep what this device already knew (first seen, live payload fields the row lacks).
  const merged: UiSwarmApproval[] = fresh.map((a) => {
    const cur = byId.get(a.request_id);
    return withHold(cur ? { ...cur, ...Object.fromEntries(Object.entries(a).filter(([k, v]) => keepField(k, v))), at: cur.at ?? now } : { ...a, at: now, seenAt: now });
  });
  const stale = valid.some((a) => a.stale === true);
  for (const cur of run.approvals) {
    if (listed.has(cur.request_id)) continue;
    // (The grace runs from when THIS device first saw it: the server's `at` carries delivery delay and clock skew.)
    if (stale || (cur.live && (cur.seenAt ?? cur.at ?? 0) > now - LIVE_ASK_GRACE_MS)) merged.push(cur);
    // Gone from the store with no `responded` seen here: someone answered it on another screen (or it timed out).
    else resolved = { ...resolved, [cur.request_id]: { state: "elsewhere", at: now } };
  }
  const same = merged.length === run.approvals.length && merged.every((a, i) => JSON.stringify(a) === JSON.stringify(run.approvals[i]));
  if (same && resolved === run.resolved) return run;
  return { ...run, approvals: same ? run.approvals : merged, resolved: keepResolved(resolved) };
}

function memberFromRow(m: UiSwarmMember, row: SwarmMember): UiSwarmMember {
  const status = memberStatusOf(row.status, m.status);
  const cur = row.current_tool;
  const seeded = cur && cur.name && !m.steps.length ? [{ name: cur.name, args: cur.args ?? null, preview: cur.preview ?? null, at: Date.now() }] : m.steps;
  return {
    ...m,
    kind: row.kind ?? m.kind,
    parentId: row.parent_id && row.parent_id !== "root" ? row.parent_id : m.parentId,
    sessionId: row.session_id ?? m.sessionId,
    goal: row.goal || m.goal,
    node: row.node ?? m.node,
    // The store wins over the stream except that a finished member never reverts to running from an older snapshot.
    status: nextMemberStatus(m.status, status),
    depth: Math.max(0, (num(row.depth) ?? m.depth + 1) - 1),
    model: row.model ?? m.model,
    startedAt: swarmMs(row.started_at) ?? m.startedAt,
    finishedAt: swarmMs(row.finished_at) ?? m.finishedAt,
    toolCount: Math.max(m.toolCount, num(row.tool_count) ?? 0),
    costUsd: num(row.cost_usd) ?? m.costUsd,
    inputTokens: num(row.input_tokens) ?? m.inputTokens,
    outputTokens: num(row.output_tokens) ?? m.outputTokens,
    summary: row.summary ?? m.summary,
    result: row.result ?? m.result,
    resultRef: row.result_ref ?? m.resultRef,
    boardItem: row.board_item ?? m.boardItem,
    tier: row.tier ?? m.tier,
    steps: seeded,
    waitingOn: row.waiting_on !== undefined ? waitingOf(row.waiting_on) : m.waitingOn,
    liveText: isMemberActive(nextMemberStatus(m.status, status)) ? m.liveText : "",
    ...(m.livePos && !isMemberActive(nextMemberStatus(m.status, status)) ? { livePos: closeLive(m.livePos, Date.now()) } : {}),
  };
}

/* ---------------- views ---------------- */

export interface MemberRow { member: UiSwarmMember; indent: number }

/**
 * The members the card lists (never the root itself), parents before their children, nested at most two levels
 * deep (deeper ones show at depth 1). A member whose parent is unknown is listed at the top level.
 */
export function memberRows(run: UiSwarmRun): MemberRow[] {
  const all = Object.values(run.members).filter((m) => m.kind !== "root");
  const ids = new Set(all.map((m) => m.id));
  const parentOf = (m: UiSwarmMember) => (m.parentId && m.parentId !== "root" && ids.has(m.parentId) && m.parentId !== m.id ? m.parentId : null);
  const kids = new Map<string | null, UiSwarmMember[]>();
  for (const m of all) { const p = parentOf(m); kids.set(p, [...(kids.get(p) ?? []), m]); }
  const byOrder = (a: UiSwarmMember, b: UiSwarmMember) => a.order - b.order || (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id);
  const out: MemberRow[] = [];
  const seen = new Set<string>();
  const walk = (p: string | null, indent: number) => {
    for (const m of (kids.get(p) ?? []).sort(byOrder)) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push({ member: m, indent: Math.min(indent, 1) });
      walk(m.id, indent + 1);
    }
  };
  walk(null, 0);
  // A parent loop (bad data) leaves members unreached: list them anyway.
  for (const m of all.sort(byOrder)) if (!seen.has(m.id)) out.push({ member: m, indent: 0 });
  return out;
}

/** What a member is doing now, in the same words as tool rows ("Clicking on your computer · TextEdit"). */
export function stepLabel(step: Pick<SwarmStep, "name" | "args" | "preview">, tense: "running" | "done" = "running"): { label: string; target?: string } {
  if (isPlainStep(step)) return { label: step.name.trim() };   // the instance's own words, once
  const d = describeTool(step.name, step.args, step.preview);
  const target = d.target && !/^[\w.]+\((…|\.\.\.)?\)$/.test(d.target) ? d.target : undefined;
  return { label: tense === "running" ? d.running : d.done, ...(target ? { target } : {}) };
}
export function currentStep(m: UiSwarmMember): SwarmStep | null {
  if (!isMemberActive(m.status)) return null;
  for (let i = m.steps.length - 1; i >= 0; i--) if (isPlainStep(m.steps[i]!) || !describeTool(m.steps[i]!.name, m.steps[i]!.args, m.steps[i]!.preview).quiet) return m.steps[i]!;
  return null;
}

/** Spend: the run's own figure, else the members' costs added up. */
export function runSpend(run: UiSwarmRun): number {
  // A coding agent (member `coder:*`) bills the user's own subscription, not Vixi: its row shows it, the total leaves it out.
  const sum = Object.values(run.members).reduce((a, m) => a + (m.id.startsWith("coder:") ? 0 : m.costUsd || 0), 0);
  return Math.max(run.spentUsd || 0, sum);
}
/** The run's elapsed ms (to now while it runs). */
export function runElapsed(run: UiSwarmRun, now = Date.now()): number {
  const starts = Object.values(run.members).map((m) => m.startedAt).filter((x): x is number => x !== null);
  const start = run.createdAt ?? (starts.length ? Math.min(...starts) : null);
  if (start === null) return 0;
  const ends = Object.values(run.members).map((m) => m.finishedAt).filter((x): x is number => x !== null);
  const end = isSwarmRunActive(effectiveRunStatus(run)) ? now : run.finishedAt ?? (ends.length ? Math.max(...ends) : now);
  return Math.max(0, end - start);
}
/** The run's status as the person should read it: a run with no `swarm.run` yet follows its members. */
export function effectiveRunStatus(run: UiSwarmRun): SwarmRunStatus {
  if (TERMINAL_RUN.has(run.status) || run.updatedAt !== null || run.loaded) return run.status;
  const ms = Object.values(run.members).filter((m) => m.kind !== "root");
  if (!ms.length) return run.status;
  if (ms.some((m) => isMemberActive(m.status))) return ms.some((m) => m.status === "running") ? "running" : "waiting";
  if (ms.some((m) => m.status === "interrupted")) return "interrupted";
  if (ms.every((m) => m.status === "stopped")) return "stopped";
  return ms.some((m) => m.status === "failed") && !ms.some((m) => m.status === "done") ? "failed" : "done";
}

/** ask_user questions to the person that have no answer yet (oldest first). */
export function openQuestions(run: UiSwarmRun): SwarmMessage[] {
  // An answer, or the system note of an expired question (`reply_to` = the question, `meta.expired`), closes it.
  const answered = new Set(run.messages.filter((m) => m.kind === "answer" || (m.kind === "system" && m.meta?.expired)).map((m) => m.reply_to).filter((x): x is number => typeof x === "number"));
  return run.messages.filter((m) => m.kind === "question" && (m.to_id === "user" || m.to_id === "root") && !answered.has(m.id) && !m.read_at);
}
/** Every ask_user question with its answer (if any). */
export function questions(run: UiSwarmRun): Array<{ q: SwarmMessage; answer: SwarmMessage | null }> {
  const answers = new Map<number, SwarmMessage>();
  for (const m of run.messages) if (m.kind === "answer" && typeof m.reply_to === "number") answers.set(m.reply_to, m);
  return run.messages.filter((m) => m.kind === "question" && (m.to_id === "user" || m.to_id === "root")).map((q) => ({ q, answer: answers.get(q.id) ?? null }));
}
/** Mail between members (questions to the person render as their own cards, not here). */
export function mailFeed(run: UiSwarmRun): SwarmMessage[] {
  return run.messages.filter((m) => !(m.kind === "question" && m.to_id === "user"));
}

export const BOARD_ORDER = ["doing", "claimed", "blocked", "todo", "done", "failed"] as const;
/** Board items grouped by status (BOARD_ORDER), empty groups left out, items by id number. */
export function boardGroups(run: UiSwarmRun): Array<{ status: SwarmBoardItem["status"]; items: SwarmBoardItem[] }> {
  const n = (id: string) => Number(id.replace(/\D+/g, "")) || 0;
  const items = Object.values(run.board).sort((a, b) => n(a.id) - n(b.id) || a.id.localeCompare(b.id));
  return BOARD_ORDER.map((status) => ({ status, items: items.filter((i) => i.status === status) })).filter((g) => g.items.length);
}

/** Who a member id is, for the board and mail ("You", "Vixi", the helper's goal). */
export function memberName(run: UiSwarmRun, id: string | null | undefined): { kind: "you" | "root" | "all" | "member" | "unknown"; label: string } {
  if (!id) return { kind: "unknown", label: "" };
  if (id === "user") return { kind: "you", label: "" };
  if (id === "root") return { kind: "root", label: "" };
  if (id === "*") return { kind: "all", label: "" };
  const m = run.members[id];
  return m ? { kind: "member", label: m.goal || id } : { kind: "unknown", label: id.replace(/^(session|teammate):/, "") };
}

/**
 * Which run each `delegate_task` call stands for. A run that names its opening call (`call_id`) goes there; the rest
 * go, oldest first, to the first unclaimed delegate_task call that started at most `slackMs` after the run was created
 * (or any later one). Calls are given in thread order with their start time. One run per call; later calls of the same
 * turn that opened no new run map to nothing (the card already shows their helpers).
 */
export function assignRuns(
  calls: Array<{ id: string; callId?: string; startedAt: number | null; turn: string }>,
  runs: UiSwarmRun[],
  slackMs = 120_000,
): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const taken = new Set<string>();
  for (const r of runs) {
    if (!r.callId) continue;
    const c = calls.find((x) => x.callId === r.callId);
    if (c && !taken.has(c.id)) { out.set(c.id, r.id); used.add(r.id); taken.add(c.id); }
  }
  const pending = runs.filter((r) => !used.has(r.id)).sort((a, b) => (runStart(a) ?? Infinity) - (runStart(b) ?? Infinity));
  const turnsWithRun = new Set<string>([...out.keys()].map((cid) => calls.find((c) => c.id === cid)!.turn));
  for (const r of pending) {
    const start = runStart(r);
    // The nearest call that started before the run did (plus slack); an unknown start takes the last free call.
    let best: (typeof calls)[number] | null = null;
    for (const c of calls) {
      if (taken.has(c.id) || turnsWithRun.has(c.turn)) continue;
      // The first call of the latest such turn (a turn's later delegate_task calls join its card).
      if ((start === null || c.startedAt === null || c.startedAt <= start + slackMs) && c.turn !== best?.turn) best = c;
    }
    if (!best) best = calls.find((c) => !taken.has(c.id) && !turnsWithRun.has(c.turn)) ?? null;
    if (best) { out.set(best.id, r.id); taken.add(best.id); turnsWithRun.add(best.turn); }
  }
  return out;
}
function runStart(r: UiSwarmRun): number | null {
  const starts = Object.values(r.members).map((m) => m.startedAt).filter((x): x is number => x !== null);
  return r.createdAt ?? (starts.length ? Math.min(...starts) : null);
}

/** Tokens in a compact form ("12.4k"). */
export function compactTokens(n: number): string {
  if (!n) return "0";
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}
/** Dollars, with cents (or a tenth of a cent under 1 ¢). */
export function usd(n: number): string {
  if (!n) return "$0.00";
  return n < 0.01 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`;
}

/* ---------------- §7 HTTP ---------------- */

type Req = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
const enc = encodeURIComponent;
const BASE = "/u/hermes-cloud/swarm";

/** `client.swarm`: the swarm routes through the edge (wakes a sleeping instance). */
export class SwarmApi {
  constructor(private req: Req) {}
  /** A chat's runs, newest first. An instance without swarms (404) gives []. */
  async runs(sessionId: string, _opts?: { noWake?: boolean }): Promise<SwarmRun[]> {
    try {
      const r = await this.req<{ runs?: SwarmRun[] }>(`${BASE}/runs?session=${enc(sessionId)}`);
      return Array.isArray(r?.runs) ? r.runs : [];
    } catch (e) {
      if ((e as { status?: number }).status === 404) return [];
      throw e;
    }
  }
  run(runId: string, _opts?: { noWake?: boolean }) { return this.req<SwarmRunSnapshot>(`${BASE}/runs/${enc(runId)}`); }
  stopRun(runId: string) { return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}/stop`, { method: "POST", json: {} }); }
  stopMember(runId: string, memberId: string) { return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}/members/${enc(memberId)}/stop`, { method: "POST", json: {} }); }
  steer(runId: string, memberId: string, text: string) { return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}/members/${enc(memberId)}/steer`, { method: "POST", json: { text } satisfies SwarmSteerBody }); }
  answer(runId: string, messageId: number, text: string) { return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}/answer`, { method: "POST", json: { message_id: messageId, text } satisfies SwarmAnswerBody }); }
  send(runId: string, to: string, text: string) { return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}/messages`, { method: "POST", json: { to, text } satisfies SwarmPostMessageBody }); }
  /** Always `{messages}` (an older instance answered the gateway's own body: `{data}` or a bare list). */
  async transcript(runId: string, memberId: string): Promise<SwarmTranscriptReply> {
    const r = await this.req<SwarmTranscriptReply | { data?: SwarmTranscriptReply["messages"] } | SwarmTranscriptReply["messages"]>(`${BASE}/members/${enc(memberId)}/transcript?run=${enc(runId)}`);
    const rows = Array.isArray(r) ? r : Array.isArray((r as SwarmTranscriptReply)?.messages) ? (r as SwarmTranscriptReply).messages : Array.isArray((r as { data?: unknown })?.data) ? (r as { data: SwarmTranscriptReply["messages"] }).data : [];
    return { messages: rows };
  }
  /** Answer a helper's approval ask (also after the root turn ended). 404 `not_pending` = already answered or expired. */
  approve(runId: string, requestId: string, choice: SwarmApprovalBody["choice"], reason?: string) {
    return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}/approvals`, { method: "POST", json: { request_id: requestId, choice, ...(reason ? { reason: reason.slice(0, 2000) } : {}) } satisfies SwarmApprovalBody });
  }
  resume(runId: string) { return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}/resume`, { method: "POST", json: {} }); }
  setBudget(runId: string, budgetUsd: number) { return this.req<SwarmOkReply>(`${BASE}/runs/${enc(runId)}`, { method: "PATCH", json: { budget_usd: budgetUsd } satisfies SwarmPatchRunBody }); }
  watchSession(sessionId: string) { return this.req<SwarmOkReply>(`${BASE}/sessions/${enc(sessionId)}/watch`, { method: "POST", json: {} }); }
  unwatchSession(sessionId: string) { return this.req<SwarmOkReply>(`${BASE}/sessions/${enc(sessionId)}/watch`, { method: "DELETE" }); }
  /** Every run of a chat as snapshots (a run whose snapshot fails keeps its row alone). */
  async snapshots(sessionId: string, opts?: { noWake?: boolean }): Promise<SwarmRunSnapshot[]> {
    const runs = await this.runs(sessionId, opts);
    return Promise.all(runs.map((r) => this.run(r.id, opts).catch(() => ({ run: r, members: [], board: [], messages: [] } as SwarmRunSnapshot))));
  }
  /** Every run of a chat folded into one state (what a reload starts from). */
  async load(sessionId: string, into: SwarmState = emptySwarm()): Promise<SwarmState> {
    return (await this.snapshots(sessionId)).reduce(mergeSnapshot, into);
  }
}
