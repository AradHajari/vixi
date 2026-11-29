// Mock of Vixi swarms (docs/SWARM.md §6, §7, §14): scripted runs in the chat that stream subagent.* + swarm.* events like
// the instance, the §7/§14 routes (`/hermes-cloud/swarm/...` behind the edge) over the same in-memory store, and the §14.2
// account events (`swarm.ask`, `swarm.ask.done`, `swarm.event`) on the person's socket, so the run card, the helper tree,
// helper chats and helper asks can be driven end to end and after a reload. Stop, steer, watch, answer and approve act on
// the running script. Trigger phrases (the first that matches wins; SWARM_TRIGGER matches them all):
//   "helper approval"   a depth-2 helper asks to run `rm -rf ./dist`; waits for POST approvals (or the chat route)
//   "helper question"   a depth-1 helper asks you a question (swarm.message question + swarm.ask) and waits
//   "helpers stop"      you stop one helper, then Vixi "restarts": the run ends interrupted (POST resume continues it)
//   "helper fails"      a helper ends failed; another has a failing tool call and recovers
//   "long helper names" an 80-character goal, a Japanese one and an Arabic (RTL) one
//   "many helpers"      36 helpers (30 at depth 1, 6 at depth 2), paced to at most ~17 events/s at the e2e pace
//   "deep helpers"      a 5-level tree with queued, running and done helpers
//   anything else ("use helpers", "swarm", "test my app"): the Mac + Windows PC test run
import type http from "node:http";
import { randomBytes } from "node:crypto";
import { shapeApprovalRequest } from "@hermes/protocol";
import type {
  SwarmApproval, SwarmAsk, SwarmBoardItem, SwarmMember, SwarmMemberStatus, SwarmMessage, SwarmPathStep, SwarmRun, SwarmRunNotice,
  SwarmRunSnapshot, SwarmRunStatus, SwarmScreenLease, SwarmWaitingOn, SwarmWireMessage,
} from "../../protocol/src/index.ts";

/** Messages leave the mock in the instance's wire shape (`from`/`to`, choices in `meta.options`), like hermes_cloud's
 *  swarm_store.message_dict, so the client's normaliser is what the mock exercises. HTTP bodies carry `run_id`. */
const wire = (m: SwarmMessage): SwarmWireMessage => ({
  id: m.id, ...(m.run_id ? { run_id: m.run_id } : {}), from: m.from_id, to: m.to_id, kind: m.kind, body: m.body, ref: m.ref ?? null,
  created_at: m.created_at, read_at: m.read_at ?? null, reply_to: m.reply_to ?? null, meta: m.options ? { options: m.options } : {},
});
/** On the stream the row names its run as `swarm_run_id` (§6). */
const wireEvent = (m: SwarmMessage): SwarmWireMessage => {
  const { run_id, ...w } = wire(m);
  return { ...w, swarm_run_id: run_id };
};

type Frame = { ch: string; kind: string; body?: unknown };
interface Deps {
  json: (res: http.ServerResponse, status: number, body?: unknown) => void;
  err: (res: http.ServerResponse, status: number, code: string, message: string) => void;
  body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  /** ms per script beat (scaled with MOCK_CHUNK_MS). */
  stepMs: number;
  /** The person's account socket (`/v1/connect`): `swarm.ask`, `swarm.ask.done`, `swarm.event` (§14.2). */
  push?: (userId: string, frame: Frame) => void;
  /** One row into a chat's journal (followers on /stream), for events after the turn that ran the swarm has ended. */
  journal?: (userId: string, sessionId: string, event: string, data: Record<string, unknown>) => void;
  /** Starts a continuation turn in the root chat (POST runs/<id>/resume): its API run id, or null when the chat is busy. */
  resume?: (userId: string, sessionId: string, message: string) => string | null;
  /** How long a helper's approval waits for an answer before it expires (default 5 min, like the root's approvals). */
  askTimeoutMs?: number;
}

type Row = Record<string, unknown>;
/** One tool call of a member; `result`/`error` are what its `subagent.tool_done` reports. */
interface Step { name: string; args: Record<string, unknown>; preview: string | null; callId: string; at: number; result?: string; error?: boolean }
type Mem = SwarmMember & {
  order: number;
  /** task_index / task_count its subagent.start reports. */
  task: [number, number];
  steps: Step[];
  /** Transcript rows after the task row (assistant tool calls, tool results, steers, the summary). */
  rows: Row[];
  /** Steers not acted on yet (the next step takes them) and the ones it acted on (the summary acknowledges them). */
  inbox: string[];
  heard: string[];
  /** What the member is "writing" right now: `live_text` and, while watched, `subagent.text` deltas. */
  typing: { text: string; at: number; ms: number } | null;
  sent: number;
  /** The tool call running now (its `subagent.tool_done` is still to come). */
  open: Step | null;
};
interface OpenAsk {
  kind: "approval" | "question";
  requestId: string;
  memberId: string;
  messageId?: number;
  approval?: SwarmApproval;
  ask: SwarmAsk;
  outcome?: "allowed" | "denied" | "answered" | "expired";
  choice?: string;
  answer?: string;
}
interface RunRec {
  userId: string;
  sessionId: string;
  chatRunId: string;
  messageId: string;
  run: SwarmRun;
  members: Map<string, Mem>;
  board: Map<string, SwarmBoardItem>;
  messages: SwarmMessage[];
  notices: SwarmRunNotice[];
  screens: Record<string, SwarmScreenLease>;
  asks: Map<string, OpenAsk>;
  /** member id → watch lease end (ms). */
  watches: Map<string, number>;
  ticker: ReturnType<typeof setInterval> | null;
  halted: boolean;
  chatStopped: () => boolean;
  /** Halt-aware sleeps and condition waits to wake early. */
  onHalt: Set<() => void>;
  pokes: Set<() => void>;
  nextSlot: number;
  msgSeq: number;
  send: (event: string, data: Record<string, unknown>) => void;
}

/** What a scenario's script returns: the root's final answer and how the run ends (default done). */
interface Outcome { text: string; status?: SwarmRunStatus }
interface Scenario {
  title: string;
  intro: string;
  tasks: Array<{ goal: string; node?: string }>;
  budget?: number;
  maxDepth?: number;
  play: (s: Script) => Promise<Outcome>;
}
type AddOpts = { node?: string | null; parent?: string | null; board?: string | null; idx?: number; count?: number; queued?: boolean; tier?: string | null };
type StepOpts = { preview?: string | null; result?: string; error?: boolean };
type BoardInput = Omit<SwarmBoardItem, "run_id" | "created_at" | "updated_at" | "version" | "created_by">;
type ApprovalSpec = { command: string; description: string; patternKey: string; result: string };
/** What a scenario script drives (bound to its run). */
interface Script {
  add(mid: string, goal: string, o?: AddOpts): Mem;
  /** A queued member gets its slot. */
  begin(mid: string): void;
  step(mid: string, name: string, args?: Record<string, unknown>, o?: StepOpts): Step | null;
  /** Ends the member's running tool call now (else its next step does). */
  done(mid: string, o?: { result?: string; error?: boolean }): void;
  wait(mid: string, on: SwarmWaitingOn | null): void;
  say(mid: string, text: string): void;
  finish(mid: string, status: "done" | "failed", summary: string, result?: Record<string, unknown>): boolean;
  stop(mid: string, summary?: string): string[];
  member(mid: string): Mem | undefined;
  active(mid: string): boolean;
  beat(k?: number): Promise<void>;
  /** One action slot of a shared pace (`ms` apart): many helpers never flood the stream. */
  slot(ms: number): Promise<void>;
  runEvent(): void;
  notice(level: "info" | "warn", text: string): void;
  mail(m: Omit<SwarmMessage, "id" | "created_at" | "run_id">): SwarmMessage;
  boardAdd(item: BoardInput): void;
  boardSet(bid: string, patch: Partial<SwarmBoardItem>): void;
  screen(node: string, mid: string | null, goal?: string): void;
  spend(usd: number): void;
  approve(mid: string, c: ApprovalSpec): Promise<"once" | "session" | "deny" | "expired" | "stopped">;
  ask(mid: string, question: string, options: string[], timeoutMs?: number): Promise<string | null>;
  runId: string;
  stepMs: number;
}

export const SWARM_TRIGGER = /\b(swarm|helpers?|test my app|split (this|it) up)\b/i;
/** The continuation turn POST runs/<id>/resume starts (an internal prompt the clients hide, like the sidecar's). */
const RESUME = /^\s*\[VIXI RESUME\] Continue the helpers of swarm (run_[0-9a-f]{12})/;

const HALT = Symbol("halt");
const ACTIVE = new Set<SwarmMemberStatus>(["queued", "running", "waiting"]);
const isActive = (m: SwarmMember | undefined): m is Mem => !!m && ACTIVE.has(m.status);
const now = () => Date.now() / 1000;
const hex = (n: number) => randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const THOUGHTS = [
  "Let me look at what is there first.",
  "That gives me the picture. Next I’ll check the details.",
  "Good, that part is fine. Moving on to the next one.",
  "One more check before I write this up.",
  "I have what I need for this step.",
];

export function createSwarmMock(d: Deps) {
  const runs = new Map<string, RunRec>();
  const bySession = new Map<string, string[]>();
  const askTimeout = d.askTimeoutMs ?? 300_000;

  /* ---------------- emission ---------------- */
  const account = (r: RunRec, kind: string, body: Record<string, unknown>) => d.push?.(r.userId, { ch: "events", kind, body });
  /** One §6 event on the root chat (live turn, else journal) and, for swarm/subagent/helper-approval events, the same as
   *  `swarm.event` on the person's socket (§14.2), so a second screen of the person stays live without the chat open. */
  /** The chat's journaled helper cards (instance events_journal.session_cards): `GET /hermes-cloud/sessions/<id>/approvals`. */
  const journal = new Map<string, { card: Record<string, unknown>; at: number; answer: Record<string, unknown> | null; expired: boolean }[]>();
  const journalCard = (r: RunRec, type: string, data: Record<string, unknown>) => {
    const key = `${r.userId}:${r.sessionId}`;
    const rid = String(data.request_id ?? "");
    if (!rid) return;
    const list = journal.get(key) ?? [];
    const row = list.find((c) => c.card.request_id === rid);
    if (type === "approval.request" && !row) journal.set(key, [...list, { card: data, at: Date.now() / 1000, answer: null, expired: false }].slice(-200));
    else if (row && !row.answer && !row.expired) {
      if (type === "approval.responded") row.answer = data;
      else if (type === "approval.expired") row.expired = true;
    }
  };
  const emit = (r: RunRec, type: string, data: Record<string, unknown>) => {
    if (type === "approval.request" || type === "approval.responded" || type === "approval.expired") journalCard(r, type, data);
    r.send(type, data);
    if (/^(subagent|swarm|approval)\./.test(type)) account(r, "swarm.event", { sessionId: r.sessionId, event: { type, ...data } });
  };
  const env = (r: RunRec) => ({ swarm_run_id: r.run.id, run_id: r.chatRunId, message_id: r.messageId });
  const fields = (r: RunRec, m: Mem) => ({
    ...env(r), member_id: m.id, subagent_id: m.id, goal: m.goal, node: m.node, parent_id: m.parent_id, depth: m.depth,
    child_session_id: m.session_id, model: m.model, board_item: m.board_item ?? null,
  });
  const stepLabel = (m: Mem) => (m.status === "running" && m.open ? m.open.preview ?? m.open.name : m.status === "waiting" ? m.waiting_on?.detail ?? null : null);
  const memberView = (m: Mem) => ({
    id: m.id, kind: m.kind, status: m.status, goal: m.goal, node: m.node, parent_id: m.parent_id, depth: m.depth, cost_usd: m.cost_usd,
    step: stepLabel(m), board_item: m.board_item ?? null, tier: m.tier ?? null, waiting_on: m.waiting_on ?? null,
  });
  const runEvent = (r: RunRec, m?: Mem) => {
    r.run.updated_at = now();
    emit(r, "swarm.run", {
      ...env(r), title: r.run.title, status: r.run.status, budget_usd: r.run.budget_usd, spent_usd: Math.round(r.run.spent_usd * 1000) / 1000,
      members_count: [...r.members.values()].filter((x) => x.kind !== "root").length, created_at: r.run.created_at, call_id: r.run.call_id ?? null,
      root_session_id: r.sessionId, ...(m ? { member: memberView(m) } : {}),
    });
  };
  const notice = (r: RunRec, level: "info" | "warn", text: string) => {
    const n: SwarmRunNotice = { level, text, at: now() };
    r.notices.push(n);
    if (r.notices.length > 20) r.notices.splice(0, r.notices.length - 20);
    emit(r, "swarm.notice", { ...env(r), ...n });
  };
  const mail = (r: RunRec, m: Omit<SwarmMessage, "id" | "created_at" | "run_id">) => {
    const msg: SwarmMessage = { ...m, id: ++r.msgSeq, run_id: r.run.id, created_at: now() };
    r.messages.push(msg);
    emit(r, "swarm.message", { ...env(r), message: wireEvent(msg) });
    return msg;
  };
  const boardAdd = (r: RunRec, item: BoardInput) => {
    const it: SwarmBoardItem = { ...item, run_id: r.run.id, created_by: "root", created_at: now(), updated_at: now(), version: 1 };
    r.board.set(it.id, it);
    emit(r, "swarm.board", { ...env(r), item: it });
  };
  const boardSet = (r: RunRec, bid: string, patch: Partial<SwarmBoardItem>) => {
    const cur = r.board.get(bid);
    if (!cur) return;
    const next = { ...cur, ...patch, version: cur.version + 1, updated_at: now() };
    r.board.set(bid, next);
    emit(r, "swarm.board", { ...env(r), item: next });
  };
  const screen = (r: RunRec, node: string, mid: string | null, goal?: string) => {
    const m = mid ? r.members.get(mid) : undefined;
    if (m) r.screens[node] = { holder: m.session_id, holder_goal: goal ?? m.goal, since: now(), member_id: m.id };
    else delete r.screens[node];
    const sc = r.screens[node];
    emit(r, "swarm.screen", { swarm_run_id: r.run.id, run_id: r.chatRunId, node, holder: sc?.holder ?? null, holder_goal: sc?.holder_goal ?? null, member_id: sc?.member_id ?? null, since: sc?.since ?? null });
  };

  /* ---------------- members ---------------- */
  const setTyping = (m: Mem, text?: string) => {
    m.typing = { text: text ?? THOUGHTS[m.steps.length % THOUGHTS.length]!, at: Date.now(), ms: Math.max(200, d.stepMs * 0.9) };
    m.sent = 0;
  };
  /** The text the member is writing right now (only while it works). */
  const liveText = (m: Mem) => {
    if (m.status !== "running" || !m.typing) return "";
    const { text, at, ms } = m.typing;
    return text.slice(0, Math.max(1, Math.ceil(text.length * Math.min(1, (Date.now() - at) / ms))));
  };
  const pathOf = (r: RunRec, m: Mem): SwarmPathStep[] => {
    const out: SwarmPathStep[] = [];
    for (let x: Mem | undefined = m; x; x = x.parent_id ? r.members.get(x.parent_id) : undefined) out.unshift({ member_id: x.id, goal: x.goal, node: x.node });
    return out;
  };
  const start = (r: RunRec, m: Mem) => {
    Object.assign(m, { status: "running", started_at: now(), waiting_on: null });
    emit(r, "subagent.start", { ...fields(r, m), task_index: m.task[0], task_count: m.task[1], tool_name: "delegate_task", preview: m.goal });
    runEvent(r, m);
    setTyping(m);
  };
  const add = (r: RunRec, mid: string, goal: string, o: AddOpts = {}) => {
    const parent = o.parent ? r.members.get(o.parent) : undefined;
    const m: Mem = {
      run_id: r.run.id, id: mid, kind: "child", parent_id: o.parent ?? null, session_id: `ses_child_${mid}`, goal, node: o.node ?? null,
      status: "queued", model: "gemini-4-carbon", depth: parent ? parent.depth + 1 : 1, started_at: null, finished_at: null, tool_count: 0,
      cost_usd: 0, input_tokens: 0, output_tokens: 0, summary: null, board_item: o.board ?? null, tier: o.tier ?? null, waiting_on: null,
      order: r.members.size, task: [o.idx ?? 0, o.count ?? 1], steps: [], rows: [], inbox: [], heard: [], typing: null, sent: 0, open: null,
    };
    // A stopped helper spawns nothing: the script's later calls on this member are no-ops (it is not in the run).
    if (parent && !isActive(parent)) return m;
    r.members.set(mid, m);
    if (o.queued) {
      m.waiting_on = { kind: "slot", detail: "Waits for a free helper slot" };
      runEvent(r, m);
    } else start(r, m);
    return m;
  };
  /** A queued member gets its slot. */
  const begin = (r: RunRec, mid: string) => {
    const m = r.members.get(mid);
    if (m && m.status === "queued") start(r, m);
  };
  const closeCall = (r: RunRec, m: Mem, o: { result?: string; error?: boolean } = {}) => {
    const st = m.open;
    if (!st) return;
    m.open = null;
    const isError = o.error ?? st.error ?? false;
    const result = o.result ?? st.result ?? (isError ? "Error" : "OK");
    m.rows.push({ role: "tool", tool_call_id: st.callId, tool_name: st.name, content: result, timestamp: now() });
    emit(r, "subagent.tool_done", { ...fields(r, m), tool_name: st.name, tool_call_id: st.callId, is_error: isError, duration_ms: Date.now() - st.at, preview: clip(result, 1000) });
  };
  const step = (r: RunRec, mid: string, name: string, args: Record<string, unknown>, o: StepOpts = {}) => {
    const m = r.members.get(mid);
    if (!isActive(m) || m.status === "queued") return null;
    closeCall(r, m);
    let preview = o.preview ?? null;
    let a = args;
    // A steer lands on the member's next step (§14.4): that step follows it, the others never see it.
    if (m.inbox.length) {
      const note = m.inbox.splice(0).join(" / ");
      m.heard.push(note);
      a = { ...args, note };
      preview = `Following your note: “${clip(note, 80)}”`;
    }
    const say = m.typing?.text ?? THOUGHTS[m.steps.length % THOUGHTS.length]!;
    const st: Step = { name, args: a, preview, callId: `call_${hex(12)}`, at: Date.now(), ...(o.result !== undefined ? { result: o.result } : {}), ...(o.error ? { error: true } : {}) };
    m.steps.push(st);
    m.open = st;
    m.tool_count += 1;
    m.input_tokens += 1800 + Math.round(Math.random() * 900);
    m.output_tokens += 160 + Math.round(Math.random() * 120);
    m.cost_usd = Math.round((m.input_tokens * 3e-6 + m.output_tokens * 15e-6) * 1000) / 1000;
    r.run.spent_usd = [...r.members.values()].reduce((x, y) => x + y.cost_usd, 0) + 0.012;
    m.rows.push({ role: "assistant", content: say, timestamp: now(), tool_calls: [{ id: st.callId, type: "function", function: { name, arguments: JSON.stringify(a) } }] });
    emit(r, "subagent.tool", { ...fields(r, m), tool_name: name, args: a, preview, tool_call_id: st.callId, tool_count: m.tool_count });
    setTyping(m);
    return st;
  };
  const wait = (r: RunRec, mid: string, on: SwarmWaitingOn | null) => {
    const m = r.members.get(mid);
    if (!isActive(m) || m.status === "queued") return;
    m.status = on ? "waiting" : "running";
    m.waiting_on = on;
    runEvent(r, m);
  };
  const finish = (r: RunRec, mid: string, status: "done" | "failed" | "stopped" | "interrupted", summary: string, result?: Record<string, unknown>) => {
    const m = r.members.get(mid);
    if (!isActive(m)) return false;
    const cut = status === "stopped" || status === "interrupted";
    closeCall(r, m, cut ? { error: true, result: status === "stopped" ? "Stopped" : "Interrupted" } : {});
    let text = summary;
    if (status === "done" && (m.heard.length || m.inbox.length)) text += ` I followed your note: “${[...m.heard, ...m.inbox.splice(0)].join("”, “")}”.`;
    const started = Number(m.started_at ?? now());
    Object.assign(m, { status, summary: text, finished_at: now(), waiting_on: null, typing: null, ...(result ? { result } : {}) });
    m.rows.push({ role: "assistant", content: text, timestamp: now() });
    emit(r, "subagent.complete", {
      ...fields(r, m), status: status === "done" ? "completed" : status === "failed" ? "error" : "interrupted", summary: text, cost_usd: m.cost_usd,
      input_tokens: m.input_tokens, output_tokens: m.output_tokens, tool_count: m.tool_count, duration_seconds: Math.round((now() - started) * 10) / 10,
    });
    runEvent(r, m);
    for (const a of [...r.asks.values()]) if (a.memberId === mid) expireAsk(r, a, status, cut ? "stop" : "system");
    return true;
  };
  /** Stops a member and its whole subtree (deepest first); the ids it stopped. */
  const stopSubtree = (r: RunRec, mid: string, summary = "Stopped by you.") => {
    const ids: string[] = [];
    const walk = (id: string) => { ids.push(id); for (const m of r.members.values()) if (m.parent_id === id) walk(m.id); };
    walk(mid);
    return ids.reverse().filter((id) => finish(r, id, "stopped", summary));
  };

  /* ---------------- time ---------------- */
  const halted = (r: RunRec) => r.halted || r.chatStopped();
  const pause = (r: RunRec, ms: number) => new Promise<void>((res, rej) => {
    if (halted(r)) { rej(HALT); return; }
    const done = () => { clearTimeout(t); r.onHalt.delete(done); if (halted(r)) rej(HALT); else res(); };
    const t = setTimeout(done, ms);
    r.onHalt.add(done);
  });
  /** Waits until `cond` (true), the deadline (false) or a halt (throws HALT). Pokes (answers, steers, stops) wake it at once. */
  const waitFor = async (r: RunRec, cond: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (halted(r)) throw HALT;
      if (Date.now() >= end) return false;
      await new Promise<void>((res) => {
        const go = () => { clearTimeout(t); r.pokes.delete(go); res(); };
        const t = setTimeout(go, Math.min(d.stepMs, 100));
        r.pokes.add(go);
      });
    }
    return true;
  };
  const poke = (r: RunRec) => { for (const f of [...r.pokes]) f(); };
  const halt = (r: RunRec) => {
    r.halted = true;
    const stopped: string[] = [];
    for (const m of [...r.members.values()]) if (finish(r, m.id, "stopped", "Stopped by you.")) stopped.push(m.id);
    poke(r);
    for (const f of [...r.onHalt]) f();
    return stopped;
  };

  /* ---------------- asks (§14.1, §14.2) ---------------- */
  const askDone = (r: RunRec, a: OpenAsk, via: string) =>
    account(r, "swarm.ask.done", { sessionId: r.sessionId, requestId: a.requestId, outcome: a.outcome, ...(a.choice ? { choice: a.choice } : {}), via });
  const expireAsk = (r: RunRec, a: OpenAsk, reason: string, via: string) => {
    if (a.outcome) return;
    a.outcome = "expired";
    r.asks.delete(a.requestId);
    if (a.kind === "approval") emit(r, "approval.expired", { run_id: r.chatRunId, request_id: a.requestId, reason, via, swarm: { run_id: r.run.id, member_id: a.memberId } });
    askDone(r, a, via);
    poke(r);
  };
  /** Settles a helper's approval however it was answered; false when it is not waiting (404 `not_pending`). */
  const settleApproval = (r: RunRec, requestId: string, choice: "once" | "session" | "deny", via: string) => {
    const a = r.asks.get(requestId);
    if (!a || a.kind !== "approval" || a.outcome) return false;
    a.outcome = choice === "deny" ? "denied" : "allowed";
    a.choice = choice;
    r.asks.delete(requestId);
    emit(r, "approval.responded", { run_id: r.chatRunId, request_id: requestId, choice, via, swarm: { run_id: r.run.id, member_id: a.memberId } });
    askDone(r, a, via);
    poke(r);
    return true;
  };
  /** A helper hits the approval gate on a terminal call (§4/§14.1) and blocks until it is answered, stopped or expires. */
  const approve = async (r: RunRec, mid: string, c: ApprovalSpec) => {
    const m = r.members.get(mid);
    if (!isActive(m)) return "stopped" as const;
    step(r, mid, "terminal", { command: c.command }, { preview: c.command });
    const requestId = hex(32);
    const path = pathOf(r, m);
    const description = `Helper “${m.goal}”${m.node ? ` on ${m.node}` : ""}: ${c.description}`;
    const swarm = { run_id: r.run.id, member_id: m.id, goal: m.goal, node: m.node, child_session_id: m.session_id, path, depth: m.depth, parent_id: m.parent_id };
    // Shaped like the edge's annotator does (sensitive, what, no "always" on a sensitive ask).
    const ev = shapeApprovalRequest({
      event: "approval.request", run_id: r.chatRunId, timestamp: now(), request_id: requestId, command: c.command, description,
      pattern_key: c.patternKey, pattern_keys: [c.patternKey], allow_permanent: false, allow_session: true, choices: ["once", "session", "deny"],
      message_id: r.messageId, execution_generation: 1, timer_ends_at: null, swarm,
    });
    const shared = {
      request_id: requestId, command: c.command, description, member_id: m.id, goal: m.goal, node: m.node, swarm_run_id: r.run.id, path,
      chat_run_id: r.chatRunId, sensitive: ev.sensitive === true, what: (ev.what ?? null) as SwarmApproval["what"], timer_ends_at: null,
      choices: ev.choices,
    };
    const a: OpenAsk = {
      kind: "approval", requestId, memberId: mid,
      approval: { ...shared, pattern_key: c.patternKey, child_session_id: m.session_id, depth: m.depth, parent_id: m.parent_id, generation: 1 },
      ask: { ...shared, session_id: r.sessionId, kind: "approval", at: now() } as SwarmAsk,
    };
    r.asks.set(requestId, a);
    emit(r, "approval.request", ev);
    wait(r, mid, { kind: "approval", detail: c.command });
    notice(r, "warn", `Helper “${m.goal}” is waiting for your approval.`);
    account(r, "swarm.ask", { sessionId: r.sessionId, ask: a.ask });
    await waitFor(r, () => !!a.outcome || !isActive(m), askTimeout);
    if (!a.outcome && isActive(m)) expireAsk(r, a, "timeout", "timer");
    if (!isActive(m)) return "stopped" as const;
    wait(r, mid, null);
    if (a.outcome === "allowed") { closeCall(r, m, { result: c.result }); return a.choice as "once" | "session"; }
    closeCall(r, m, { error: true, result: a.outcome === "expired" ? "BLOCKED: nobody answered in time, so the command did not run." : "BLOCKED: you said no, so the command did not run." });
    return a.outcome === "expired" ? "expired" as const : "deny" as const;
  };
  /** A helper asks the person (`ask_user`): a question in the mailbox + `swarm.ask`; blocks until answered (the answer). */
  const ask = async (r: RunRec, mid: string, question: string, options: string[], timeoutMs = askTimeout) => {
    const m = r.members.get(mid);
    if (!isActive(m)) return null;
    const q = mail(r, { from_id: mid, to_id: "user", kind: "question", body: question, options });
    step(r, mid, "ask_user", { question, options }, { preview: question });
    wait(r, mid, { kind: "answer", detail: question });
    const a: OpenAsk = {
      kind: "question", requestId: `q:${q.id}`, memberId: mid, messageId: q.id,
      ask: { session_id: r.sessionId, request_id: `q:${q.id}`, kind: "question", swarm_run_id: r.run.id, member_id: mid, path: pathOf(r, m), goal: m.goal, node: m.node, message_id: q.id, options, chat_run_id: r.chatRunId, timer_ends_at: null, at: now() },
    };
    r.asks.set(a.requestId, a);
    account(r, "swarm.ask", { sessionId: r.sessionId, ask: a.ask });
    await waitFor(r, () => !!a.outcome || !isActive(m), timeoutMs);
    if (!a.outcome && isActive(m)) expireAsk(r, a, "timeout", "timer");
    if (!isActive(m)) return null;
    wait(r, mid, null);
    if (a.outcome === "answered") { closeCall(r, m, { result: a.answer! }); return a.answer!; }
    closeCall(r, m, { error: true, result: "Nobody answered in time." });
    return null;
  };

  /* ---------------- live text while watched (§14.3) ---------------- */
  const tick = (r: RunRec) => {
    const t = Date.now();
    for (const [mid, until] of [...r.watches]) {
      if (until < t) { r.watches.delete(mid); continue; }
      const m = r.members.get(mid);
      const text = m ? liveText(m) : "";
      if (!m || text.length <= m.sent) continue;
      const delta = text.slice(m.sent);
      m.sent = text.length;
      // Never on the chat stream (nothing double-counts): only the account channel.
      account(r, "swarm.event", { sessionId: r.sessionId, event: { type: "subagent.text", ...fields(r, m), delta } });
    }
    if (!r.watches.size && r.ticker) { clearInterval(r.ticker); r.ticker = null; }
  };
  const watch = (r: RunRec, mid: string) => {
    r.watches.set(mid, Date.now() + 20_000);
    if (!r.ticker) { r.ticker = setInterval(() => tick(r), 250); r.ticker.unref?.(); }
  };

  /* ---------------- the script API scenarios use ---------------- */
  function script(r: RunRec): Script {
    return {
      add: (mid, goal, o) => add(r, mid, goal, o),
      begin: (mid) => begin(r, mid),
      step: (mid, name, args = {}, o) => step(r, mid, name, args, o),
      done: (mid, o) => { const m = r.members.get(mid); if (isActive(m)) closeCall(r, m, o); },
      wait: (mid, on) => wait(r, mid, on),
      say: (mid, text) => { const m = r.members.get(mid); if (isActive(m)) setTyping(m, text); },
      finish: (mid, status, summary, result) => finish(r, mid, status, summary, result),
      stop: (mid, summary) => stopSubtree(r, mid, summary),
      member: (mid) => r.members.get(mid),
      active: (mid) => isActive(r.members.get(mid)),
      beat: (k = 1) => pause(r, d.stepMs * k),
      slot: (ms) => { const at = Math.max(Date.now(), r.nextSlot); r.nextSlot = at + ms; return pause(r, at - Date.now()); },
      runEvent: () => runEvent(r),
      notice: (level, text) => notice(r, level, text),
      mail: (m) => mail(r, m),
      boardAdd: (item) => boardAdd(r, item),
      boardSet: (bid, patch) => boardSet(r, bid, patch),
      screen: (node, mid, goal) => screen(r, node, mid, goal),
      spend: (usd) => { r.run.spent_usd = Math.max(r.run.spent_usd, usd); },
      approve: (mid, c) => approve(r, mid, c),
      ask: (mid, question, options, timeoutMs) => ask(r, mid, question, options, timeoutMs),
      runId: r.run.id,
      stepMs: d.stepMs,
    };
  }

  /* ---------------- the run around a scenario ---------------- */
  const newRun = (ctx: PlayCtx, title: string, o: { budget?: number; maxDepth?: number } = {}): RunRec => {
    const id = `run_${hex(12)}`;
    const t0 = now();
    const r: RunRec = {
      userId: ctx.userId, sessionId: ctx.sessionId, chatRunId: ctx.chatRunId, messageId: ctx.messageId,
      run: { id, root_session_id: ctx.sessionId, title, status: "running", created_at: t0, updated_at: t0, budget_usd: o.budget ?? 0.5, spent_usd: 0, max_depth: o.maxDepth ?? 2, auto_resume: 1, call_id: `call_${hex(10)}` },
      members: new Map(), board: new Map(), messages: [], notices: [], screens: {}, asks: new Map(), watches: new Map(), ticker: null,
      halted: false, chatStopped: ctx.stopped, onHalt: new Set(), pokes: new Set(), nextSlot: 0, msgSeq: 0, send: ctx.send,
    };
    runs.set(id, r);
    bySession.set(ctx.sessionId, [...(bySession.get(ctx.sessionId) ?? []), id]);
    return r;
  };
  /** Ends the run: members still going are stopped (halt) or cut off (interrupted), open asks are withdrawn. */
  const settle = (r: RunRec, out: Outcome, ownCall: boolean) => {
    const stopped = halted(r);
    if (stopped) { halt(r); r.run.status = "stopped"; }
    else if (out.status === "interrupted") {
      for (const m of [...r.members.values()]) finish(r, m.id, "interrupted", "Cut off when Vixi restarted.");
      r.run.status = "interrupted";
    } else {
      for (const m of [...r.members.values()]) finish(r, m.id, "done", "Done.");
      r.run.status = out.status ?? "done";
    }
    for (const a of [...r.asks.values()]) expireAsk(r, a, "run_ended", "system");
    r.run.finished_at = now();
    runEvent(r);
    const ok = r.run.status === "done";
    if (ownCall) r.send(ok ? "tool.completed" : "tool.failed", { run_id: r.chatRunId, message_id: r.messageId, tool_call_id: r.run.call_id, tool_name: "delegate_task", preview: null, ...(ok ? {} : { error: r.run.status }) });
    // The turn is over: later events (a late steer's mail) go to the journal only.
    r.send = (event, data) => d.journal?.(r.userId, r.sessionId, event, data);
    const text = stopped ? "I stopped the helpers. Nothing was changed on your computers." : out.text;
    const rows = ownCall ? [
      { role: "assistant", content: "", timestamp: Number(r.run.created_at), tool_calls: [{ id: r.run.call_id, type: "function", function: { name: "delegate_task", arguments: JSON.stringify({ run_title: r.run.title, tasks: [] }) } }] },
      { role: "tool", tool_call_id: r.run.call_id, timestamp: now(), content: JSON.stringify({ run_id: r.run.id, results: [...r.members.values()].map((m) => ({ goal: m.goal, status: m.status, summary: m.summary })) }) },
    ] : [];
    return { text, rows };
  };

  type PlayCtx = {
    userId: string; sessionId: string; chatRunId: string; messageId: string; message: string;
    send: (event: string, data: Record<string, unknown>) => void; stopped: () => boolean;
  };
  /**
   * Runs a scripted swarm inside a chat turn. `send` = the chat stream + journal; `stopped()` = the chat run was stopped.
   * Returns the final answer text and the transcript rows to persist (the delegate_task call and its result).
   */
  async function play(ctx: PlayCtx): Promise<{ text: string; rows: Array<Record<string, unknown>> }> {
    const resumeId = RESUME.exec(ctx.message)?.[1];
    const prev = resumeId ? runs.get(resumeId) : undefined;
    if (prev && prev.userId === ctx.userId) return resumeRun(prev, ctx);
    const sc = scenarioFor(ctx.message);
    const r = newRun(ctx, sc.title, sc);
    r.send("tool.started", { run_id: ctx.chatRunId, message_id: ctx.messageId, tool_call_id: r.run.call_id, tool_name: "delegate_task", preview: sc.title, args: { run_title: sc.title, tasks: sc.tasks } });
    runEvent(r);
    let out: Outcome = { text: "" };
    try { out = await sc.play(script(r)); } catch (e) { if (e !== HALT) throw e; }
    return settle(r, out, true);
  }

  /** POST runs/<id>/resume's continuation turn: every interrupted member runs again as a new member that resumes it. */
  async function resumeRun(r: RunRec, ctx: PlayCtx) {
    Object.assign(r, { send: ctx.send, chatRunId: ctx.chatRunId, messageId: ctx.messageId, halted: false, chatStopped: ctx.stopped, nextSlot: 0 });
    r.run.status = "running";
    r.run.finished_at = null;
    const cut = [...r.members.values()].filter((m) => m.status === "interrupted").sort((a, b) => a.depth - b.depth);
    notice(r, "info", `Resuming ${cut.length} helper${cut.length === 1 ? "" : "s"} that Vixi’s restart cut off.`);
    runEvent(r);
    const s = script(r);
    const ids = new Map<string, string>();
    let out: Outcome = { text: "" };
    try {
      cut.forEach((m, i) => {
        const nid = `${m.id}~2`;
        ids.set(m.id, nid);
        const n = s.add(nid, m.goal, { node: m.node, parent: m.parent_id ? ids.get(m.parent_id) ?? m.parent_id : null, idx: i, count: cut.length });
        n.resume_of = m.id;
      });
      await s.beat();
      for (const nid of ids.values()) s.step(nid, "read_file", { path: `swarm/${r.run.id}/${nid}.notes.md` }, { preview: "Reading where it left off", result: "Notes from before the restart" });
      await s.beat();
      for (const nid of ids.values()) s.step(nid, "terminal", { command: "ls -la ~/Downloads | head" }, { preview: "ls ~/Downloads", result: "Sorted folders: Images, Documents, Installers, Archives" });
      await s.beat();
      for (const nid of [...ids.values()].reverse()) s.finish(nid, "done", "Finished the rest after the restart.");
      out = { text: "My helpers picked up where they left off and finished. Your Downloads folder is sorted by type, and I found 14 duplicate files (3.2 GB) you can delete." };
    } catch (e) { if (e !== HALT) throw e; }
    return settle(r, out, false);
  }

  /* ---------------- scenarios ---------------- */
  function scenarioFor(message: string): Scenario {
    if (/\bhelpers?[ -]approvals?\b|\bapprovals? (from|by) (a )?helpers?\b/i.test(message)) return APPROVAL;
    if (/\bhelpers?[ -]questions?\b|\bhelpers? asks?\b/i.test(message)) return QUESTION;
    if (/\bhelpers? (stop|stopped|interrupted)\b|\bstop(ped)? helpers?\b|\binterrupted helpers?\b/i.test(message)) return STOPPED;
    if (/\bhelpers? (fails?|failed|failing)\b|\bfail(ed|ing)? helpers?\b/i.test(message)) return FAILS;
    if (/\blong helper names?\b/i.test(message)) return LONG;
    if (/\bmany helpers\b/i.test(message)) return MANY;
    if (/\bdeep helpers?\b/i.test(message)) return DEEP;
    return DEFAULT;
  }

  const DEFAULT: Scenario = {
    title: "Test the app on your Mac and Windows PC",
    intro: "I’ll split this across your Mac and your Windows PC, with a third helper reading the release notes.\n\n",
    tasks: [{ goal: "Build and test on the Mac", node: "Alex's Mac" }, { goal: "Test the Windows build", node: "Windows PC" }, { goal: "Check the release notes for breaking changes" }],
    async play(s) {
      for (const [id, title, owner, deps] of [["b1", "Build the app", "mac", []], ["b2", "Run the UI tests on the Mac", "mac", ["b1"]], ["b3", "Run the UI tests on Windows", "pc", ["b1"]], ["b4", "Write up what broke", null, ["b2", "b3"]]] as const) {
        s.boardAdd({ id, title, status: id === "b1" ? "doing" : "todo", owner, deps: [...deps] });
      }
      s.add("mac", "Build and test on the Mac", { node: "Alex's Mac", board: "b1", idx: 0, count: 3 });
      s.add("pc", "Test the Windows build", { node: "Windows PC", board: "b3", idx: 1, count: 3 });
      s.add("notes", "Check the release notes for breaking changes", { idx: 2, count: 3 });
      await s.beat();
      s.step("mac", "node_run", { command: "pnpm build", node: "Alex's Mac" }, { preview: "pnpm build", result: "build/app-1.4.2.zip (48 MB)" });
      s.step("pc", "board_read", {}, { result: "4 items: b1 doing (mac)" });
      s.step("notes", "web_search", { query: "react native 0.82 breaking changes" }, { result: "8 results" });
      await s.beat();
      s.add("notes.1", "Read the changelog", { parent: "notes" });
      s.step("notes.1", "web_extract", { urls: ["https://github.com/facebook/react-native/releases"] }, { result: "react-native 0.82 release notes (12 KB)" });
      s.step("pc", "wait_for_message", { from: "mac", timeout_s: 300 });
      s.wait("pc", { kind: "mail", detail: "Waiting for the build from “Build and test on the Mac”" });
      s.runEvent();
      await s.beat(1.5);
      s.boardSet("b1", { status: "done", output: { summary: "build/app-1.4.2.zip (48 MB)" }, output_ref: `swarm/${s.runId}/build-log.txt` });
      s.mail({ from_id: "mac", to_id: "pc", kind: "text", body: "Build ready: build/app-1.4.2.zip. Start the Windows tests." });
      s.wait("pc", null);
      s.done("pc", { result: "From mac: Build ready: build/app-1.4.2.zip." });
      s.boardSet("b2", { status: "doing", owner: "mac" });
      s.boardSet("b3", { status: "doing", owner: "pc" });
      s.step("mac", "computer_use", { action: "launch_app", args: { app: "Vixi Test" } });
      s.screen("Alex's Mac", "mac", "Testing login flow");
      s.step("pc", "node_run", { command: "Expand-Archive app-1.4.2.zip; .\\VixiTest.exe --ui-tests", node: "Windows PC" }, { result: "15 tests started" });
      s.finish("notes.1", "done", "Two breaking changes: the new architecture is on by default, and Hermes is the only engine.");
      s.runEvent();
      await s.beat();
      s.step("mac", "computer_use", { action: "click", args: { app: "Vixi Test", element: "Sign in" } }, { preview: "click Sign in" });
      s.step("notes", "web_extract", { urls: ["https://reactnative.dev/blog"] });
      // Blocks like ask_user: until answered (POST answer), stopped, or a while passes.
      const a = await s.ask("pc", "The Windows build asks me to sign in. Should I use the test account, or skip the login tests on Windows?", ["Use the test account", "Skip the login tests"], s.stepMs * 60);
      if (a) s.step("pc", "computer_use", { action: "type", args: { app: "Vixi Test", text: "qa@example.com" } }, { preview: a });
      await s.beat();
      s.step("mac", "computer_use", { action: "click", args: { app: "Vixi Test", element: "Save" } }, { preview: "click Save" });
      s.finish("notes", "done", "No breaking change affects the login screen.", { status: "done", summary: "No breaking change affects the login screen.", findings: ["New architecture on by default (already on)", "Hermes-only engine: no change needed"], artifacts: [], next_steps: [] });
      s.spend(0.41);
      s.notice("warn", "This run has used 80% of its $0.50 budget.");
      s.runEvent();
      await s.beat();
      s.screen("Alex's Mac", null);
      s.boardSet("b2", { status: "done", output: { summary: "14 passed, 1 failed: Save stays disabled after sign in" } });
      s.finish("mac", "done", "14 of 15 UI tests passed. Save stays disabled after signing in.", { status: "partial", summary: "14 of 15 passed", findings: ["Save stays disabled after sign in (LoginForm.tsx)", "Everything else passed"], artifacts: [{ path: "reports/mac-ui-tests.html", what: "Test report" }], next_steps: ["Fix the Save button state"] });
      s.boardSet("b3", { status: "done", output: { summary: "15 passed" } });
      s.finish("pc", "done", "All 15 UI tests passed on Windows.", { status: "done", summary: "All 15 passed", findings: ["All UI tests passed on Windows 11"], artifacts: [{ path: "reports/windows-ui-tests.html", what: "Test report" }] });
      s.boardSet("b4", { status: "done", owner: "root", output: "One failure, Mac only: Save stays disabled after sign in." });
      return { text: "Here’s what the helpers found:\n\n- **Mac:** 14 of 15 UI tests passed. *Save* stays disabled after you sign in.\n- **Windows PC:** all 15 passed.\n- **Release notes:** nothing that touches the login screen.\n\nSo the one bug is Mac-only: the Save button state after sign in. Want me to fix it?" };
    },
  };

  /** "deep helpers": trip → flights → airlines → baggage → ANA's page (5 levels), plus queued and early-done helpers. */
  const DEEP: Scenario = {
    title: "Plan a week in Japan for two",
    intro: "I’ll plan this with a few helpers. They’ll split the work further as they go.\n\n",
    tasks: [{ goal: "Plan a week in Japan for two" }, { goal: "Check the visa rules for Canadian passports" }, { goal: "Price a 7-day Japan Rail Pass" }],
    maxDepth: 5,
    async play(s) {
      s.add("trip", "Plan a week in Japan for two", { idx: 0, count: 3 });
      s.add("visa", "Check the visa rules for Canadian passports", { idx: 1, count: 3, tier: "fast" });
      s.add("rail", "Price a 7-day Japan Rail Pass", { idx: 2, count: 3, queued: true });
      await s.beat();
      s.step("trip", "web_search", { query: "best week itinerary Tokyo Kyoto Osaka" }, { result: "10 results" });
      s.step("visa", "web_search", { query: "Japan visa Canadian passport 2026" }, { result: "6 results" });
      await s.beat();
      s.add("flights", "Find flights from Vancouver to Tokyo", { parent: "trip", idx: 0, count: 2 });
      s.add("hotel", "Find a hotel near Shinjuku station", { parent: "trip", idx: 1, count: 2, queued: true });
      s.step("flights", "web_search", { query: "YVR to HND flights March" }, { preview: "YVR → HND flights", result: "Air Canada, ANA, Zipair from $820" });
      s.step("visa", "web_extract", { urls: ["https://www.ca.emb-japan.go.jp/itpr_en/visa.html"] }, { result: "Visa-free for up to 90 days" });
      s.wait("trip", { kind: "children", detail: "Waiting for “Find flights from Vancouver to Tokyo”" });
      await s.beat();
      s.add("airlines", "Compare the three cheapest airlines", { parent: "flights" });
      s.step("airlines", "web_extract", { urls: ["https://www.google.com/travel/flights"] }, { preview: "Compare fares", result: "Zipair $820, ANA $990, Air Canada $1,040" });
      s.finish("visa", "done", "No visa needed: Canadians can stay up to 90 days. Passports must be valid for the whole stay.");
      s.begin("rail");
      s.step("rail", "web_search", { query: "JR Pass 7 day price 2026" }, { result: "¥50,000 per adult" });
      await s.beat();
      s.add("bags", "Check the baggage rules of each airline", { parent: "airlines" });
      s.step("bags", "web_search", { query: "Zipair ANA Air Canada checked baggage economy" }, { result: "3 results" });
      s.step("flights", "wait_for_message", { from: "airlines", until: { member_done: "airlines" } });
      await s.beat();
      s.add("ana", "Read ANA’s baggage page and write down the limits", { parent: "bags" });
      s.step("ana", "web_extract", { urls: ["https://www.ana.co.jp/en/us/travel-information/baggage-information/"] }, { preview: "ana.co.jp baggage", result: "2 bags × 23 kg in economy" });
      s.step("rail", "calculator", { expression: "50000 * 2 / 152" }, { preview: "2 passes in CAD", result: "≈ $658 CAD" });
      await s.beat();
      s.step("ana", "write_file", { path: "notes/ana-baggage.md" }, { result: "Wrote 6 lines" });
      s.step("bags", "web_extract", { urls: ["https://www.zipair.net/en/baggage"] }, { preview: "zipair.net baggage", result: "Carry-on only in the base fare; checked bags extra" });
      await s.beat();
      s.finish("ana", "done", "ANA economy: 2 checked bags of 23 kg each, 1 carry-on of 10 kg.");
      s.begin("hotel");
      s.step("hotel", "web_search", { query: "hotel Shinjuku station breakfast" }, { result: "14 results" });
      await s.beat();
      s.finish("bags", "done", "ANA includes 2 bags; Zipair charges for every checked bag; Air Canada includes 1.");
      s.step("airlines", "write_file", { path: "notes/airlines.md" }, { result: "Wrote the comparison" });
      s.finish("rail", "done", "A 7-day pass is ¥50,000 each (about $658 CAD for two).");
      await s.beat();
      s.finish("airlines", "done", "With bags counted, ANA is the best value: $990 with 2 bags included.");
      s.step("flights", "web_extract", { urls: ["https://www.ana.co.jp/en/ca/"] }, { preview: "ANA YVR → HND", result: "NH115, March 14, $990" });
      s.step("hotel", "web_extract", { urls: ["https://www.booking.com/"] }, { result: "3 hotels within 5 minutes of the station" });
      await s.beat();
      s.finish("flights", "done", "Best flight: ANA NH115 on March 14, $990 per person with 2 bags.");
      s.finish("hotel", "done", "Hotel Gracery Shinjuku: 4 minutes from the station, breakfast included, $180 a night.");
      s.wait("trip", null);
      s.step("trip", "write_file", { path: "notes/japan-week.md" }, { preview: "Write the plan", result: "Wrote the 7-day plan" });
      await s.beat();
      s.finish("trip", "done", "A 7-day plan: Tokyo 3 nights, Kyoto 2, Osaka 2, with flights, hotel and rail passes priced.");
      return { text: "Here’s the plan:\n\n- **Flights:** ANA NH115 on March 14, $990 each with 2 bags.\n- **Hotel:** Hotel Gracery Shinjuku, $180 a night with breakfast.\n- **Rail:** two 7-day passes, about $658 CAD.\n- **Visa:** none needed for up to 90 days.\n\nWant me to hold the flights?" };
    },
  };

  const PAGES = ["Home", "Pricing", "Sign up", "Log in", "Checkout", "Cart", "Search", "Settings", "Profile", "Billing", "Invoices", "Help center", "Contact", "About", "Careers", "Blog", "Changelog", "Getting started", "API reference", "Webhooks", "SDKs", "Status", "Security", "Privacy", "Terms", "Partners", "Integrations", "Mobile app", "Desktop app", "Community"];
  /** "many helpers": one helper per page (30) plus 6 re-checkers at depth 2, on a shared pace (≤ ~17 events/s at the e2e pace, ~12 at the dev pace). */
  const MANY: Scenario = {
    title: "Check every page of the site for broken links",
    intro: "This is a big job, so I’m starting a lot of helpers: one per page.\n\n",
    tasks: PAGES.map((p) => ({ goal: `Check the ${p} page for broken links` })),
    budget: 3,
    async play(s) {
      const gap = Math.max(10, s.stepMs / 3);
      const broken: string[] = [];
      await Promise.all(PAGES.map(async (page, i) => {
        const id = `page${i + 1}`;
        const slug = page.toLowerCase().replace(/\s+/g, "-");
        await s.slot(gap);
        s.add(id, `Check the ${page} page for broken links`, { idx: i, count: PAGES.length, tier: i % 3 === 0 ? "fast" : null });
        await s.slot(gap);
        s.step(id, "browser_navigate", { url: `https://example.com/${slug}` }, { preview: `example.com/${slug}`, result: "Loaded (200)" });
        const sub = i < 6 ? (async () => {
          const cid = `${id}.recheck`;
          await s.slot(gap);
          s.add(cid, `Re-check the ${page} links that timed out`, { parent: id });
          await s.slot(gap);
          s.step(cid, "web_extract", { urls: [`https://example.com/${slug}`] }, { result: "All answered on the second try" });
          await s.slot(gap);
          s.finish(cid, "done", "The links that timed out answer now.");
        })() : null;
        sub?.catch(() => undefined); // awaited below; a halt before that must not be an unhandled rejection
        await s.slot(gap);
        s.step(id, "browser_links", { url: `https://example.com/${slug}` }, { preview: `${12 + i} links`, result: `${12 + i} links, ${i % 4 === 0 ? 1 : 0} broken` });
        if (sub) await sub;
        await s.slot(gap);
        if (i % 4 === 0) broken.push(page);
        s.finish(id, "done", i % 4 === 0 ? `One broken link on the ${page} page.` : `All links on the ${page} page work.`);
      }));
      return { text: `I checked all ${PAGES.length} pages with ${PAGES.length + 6} helpers. ${broken.length} pages have one broken link each: ${broken.join(", ")}. Everything else works.` };
    },
  };

  const LONG_GOAL = "Go through every screen of the checkout flow and list each place where a label is cut off";
  const JA_GOAL = "日本語のゴール：東京と大阪のホテルを比較して、駅から近くて朝食付きの部屋を三つ選ぶ";
  const AR_GOAL = "راجع ملاحظات الإصدار وابحث عن أي تغيير قد يكسر شاشة تسجيل الدخول في التطبيق";
  /** "long helper names": an 80+ character goal, a Japanese one, an Arabic (RTL) one, a long sub-helper and device name. */
  const LONG: Scenario = {
    title: "Check the checkout labels, compare hotels and read the release notes",
    intro: "I’ll hand these to helpers.\n\n",
    tasks: [{ goal: LONG_GOAL, node: "Alex's MacBook Pro (Work, 16-inch)" }, { goal: JA_GOAL }, { goal: AR_GOAL }],
    async play(s) {
      s.add("labels", LONG_GOAL, { node: "Alex's MacBook Pro (Work, 16-inch)", idx: 0, count: 3 });
      s.add("ja", JA_GOAL, { idx: 1, count: 3 });
      s.add("ar", AR_GOAL, { idx: 2, count: 3 });
      await s.beat();
      s.step("labels", "computer_use", { action: "screenshot", args: { app: "Safari" } }, { preview: "Screenshot of the cart" });
      s.step("ja", "web_search", { query: "新宿 大阪 ホテル 朝食付き 駅近" }, { preview: "新宿・大阪のホテルを検索", result: "検索結果 12 件" });
      s.step("ar", "web_extract", { urls: ["https://example.com/release-notes"] }, { preview: "قراءة ملاحظات الإصدار", result: "١٢ تغييرًا" });
      await s.beat();
      s.add("labels.shots", "Take a screenshot of each checkout step at the narrowest phone width and the largest text size", { parent: "labels", node: "Alex's MacBook Pro (Work, 16-inch)" });
      s.step("labels.shots", "computer_use", { action: "resize", args: { width: 320 } }, { preview: "Resize to 320 px" });
      s.step("ja", "web_extract", { urls: ["https://www.booking.com/"] }, { preview: "候補のホテルを比較", result: "3 件の候補" });
      await s.beat();
      s.step("labels.shots", "computer_use", { action: "screenshot", args: { app: "Safari" } }, { preview: "Screenshot at 320 px, text size XXL" });
      s.finish("ar", "done", "لا يوجد تغيير يؤثر على شاشة تسجيل الدخول.");
      await s.beat();
      s.finish("labels.shots", "done", "7 screenshots: the shipping step and the coupon field cut off their labels at 320 px.");
      s.finish("ja", "done", "3つ選びました：新宿グレイスリー、なんばオリエンタル、梅田OCR（すべて駅から5分以内、朝食付き）。");
      await s.beat();
      s.finish("labels", "done", "Two labels are cut off: “Shipping method” on step 2 and “Coupon code” on step 3.");
      return { text: "All three are done:\n\n- **Checkout:** two labels are cut off at small widths.\n- **Hotels:** three picks near the stations, all with breakfast.\n- **Release notes:** nothing that touches the login screen." };
    },
  };

  /** "helper fails": the Android build fails (status error); the iOS build has a failing tool call, then recovers. */
  const FAILS: Scenario = {
    title: "Build the iOS, Android and web apps",
    intro: "I’ll build the three apps in parallel.\n\n",
    tasks: [{ goal: "Build the Android app", node: "Alex's Mac" }, { goal: "Build and test the iOS app", node: "Alex's Mac" }, { goal: "Build the web app" }],
    async play(s) {
      s.add("android", "Build the Android app", { node: "Alex's Mac", idx: 0, count: 3 });
      s.add("ios", "Build and test the iOS app", { node: "Alex's Mac", idx: 1, count: 3 });
      s.add("web", "Build the web app", { idx: 2, count: 3 });
      await s.beat();
      s.step("android", "terminal", { command: "./gradlew assembleRelease" }, { preview: "./gradlew assembleRelease", error: true, result: "FAILURE: Could not resolve com.android.tools.build:gradle:9.1.0 (connect timed out)" });
      s.step("ios", "terminal", { command: "xcodebuild test -scheme App" }, { preview: "xcodebuild test", error: true, result: "Test failed: LoginTests.testRemembersEmail (1 of 42)" });
      s.step("web", "terminal", { command: "pnpm build" }, { preview: "pnpm build", result: "Built in 41 s" });
      await s.beat();
      s.done("android");
      s.done("ios");
      s.step("android", "terminal", { command: "./gradlew assembleRelease --refresh-dependencies" }, { preview: "Retry with fresh dependencies", error: true, result: "FAILURE: Could not resolve com.android.tools.build:gradle:9.1.0 (connect timed out)" });
      s.step("ios", "terminal", { command: "xcodebuild test -scheme App -only-testing:LoginTests" }, { preview: "Re-run the failed test", result: "42 of 42 passed" });
      s.finish("web", "done", "The web app builds cleanly (41 s, 2.1 MB gzipped).");
      await s.beat();
      s.done("android");
      s.finish("android", "failed", "The Android build failed: Gradle could not download its Android plugin (the network timed out twice).", { status: "failed", summary: "Gradle plugin download timed out", findings: ["dl.google.com timed out twice"], next_steps: ["Retry when the network is back"] });
      s.step("ios", "terminal", { command: "xcodebuild archive -scheme App" }, { preview: "xcodebuild archive", result: "Archived App.xcarchive" });
      await s.beat();
      s.finish("ios", "done", "Built and tested. One flaky test failed once, then passed on a re-run.");
      return { text: "Two of the three builds worked:\n\n- **iOS:** built and tested (one flaky test passed on a re-run).\n- **Web:** built cleanly.\n- **Android:** failed. Gradle couldn’t download its plugin because the network timed out.\n\nWant me to retry the Android build?" };
    },
  };

  /** "helper approval": a depth-2 helper (under a depth-1 helper) asks to run `rm -rf ./dist`; the run waits for the answer. */
  const APPROVAL: Scenario = {
    title: "Get the repo ready for the release",
    intro: "I’ll get the repo ready with two helpers.\n\n",
    tasks: [{ goal: "Get the repo ready for the release", node: "Alex's Mac" }, { goal: "Draft the release notes from the merged PRs" }],
    async play(s) {
      s.add("repo", "Get the repo ready for the release", { node: "Alex's Mac", idx: 0, count: 2 });
      s.add("notes", "Draft the release notes from the merged PRs", { idx: 1, count: 2 });
      await s.beat();
      s.step("repo", "terminal", { command: "git status --short" }, { preview: "git status", result: "Clean working tree" });
      s.step("notes", "terminal", { command: "gh pr list --state merged --limit 30" }, { preview: "List merged PRs", result: "23 merged PRs since v1.4.1" });
      await s.beat();
      s.add("clean", "Clear the old build output", { parent: "repo", node: "Alex's Mac" });
      s.step("clean", "terminal", { command: "du -sh dist && ls dist | wc -l" }, { preview: "Measure ./dist", result: "48M dist, 212 files" });
      s.step("repo", "delegate_task", { tasks: [{ goal: "Clear the old build output" }] }, { preview: "Hand off the clean-up" });
      s.wait("repo", { kind: "children", detail: "Waiting for “Clear the old build output”" });
      s.step("notes", "read_file", { path: "CHANGELOG.md" }, { result: "Last entry: v1.4.1" });
      await s.beat();
      const asking = s.approve("clean", { command: "rm -rf ./dist", description: "recursive delete", patternKey: "recursive delete", result: "Removed ./dist (212 files, 48 MB)" });
      const writer = (async () => {
        await s.beat();
        s.step("notes", "write_file", { path: "docs/RELEASE-1.4.2.md" }, { preview: "Write the draft", result: "Wrote 23 entries" });
        await s.beat();
        s.finish("notes", "done", "The draft is in docs/RELEASE-1.4.2.md: 23 changes, 2 of them breaking.");
      })();
      const [choice] = await Promise.all([asking, writer]);
      const allowed = choice === "once" || choice === "session";
      await s.beat();
      s.step("clean", "terminal", { command: "ls dist 2>/dev/null | wc -l" }, { preview: allowed ? "Check ./dist is gone" : "Leave ./dist as it is", result: allowed ? "0" : "212" });
      await s.beat();
      s.finish("clean", "done", allowed ? "Cleared ./dist (212 files, 48 MB)." : "I did not delete ./dist because you said no. It still holds 212 files (48 MB).");
      s.wait("repo", null);
      s.step("repo", "terminal", { command: "pnpm build" }, { preview: allowed ? "Clean build" : "Build on top of the old output", result: "Built in 52 s" });
      await s.beat();
      s.finish("repo", "done", allowed ? "The repo is ready: clean build, tests green." : "The repo builds, but ./dist still has old files in it.");
      return {
        text: allowed
          ? "The repo is ready for the release. A helper cleared the old build output after you allowed it, the build is clean, and the release notes draft is in docs/RELEASE-1.4.2.md."
          : "The release notes draft is in docs/RELEASE-1.4.2.md. You said no to clearing ./dist, so it still has the old build output in it.",
      };
    },
  };

  /** "helper question": a depth-1 helper asks which photos to keep and waits for the answer. */
  const QUESTION: Scenario = {
    title: "Make a photo album from the Japan trip",
    intro: "I’ll make the album with two helpers.\n\n",
    tasks: [{ goal: "Pick the best photos from the Japan trip" }, { goal: "Design the album cover" }],
    async play(s) {
      s.add("photos", "Pick the best photos from the Japan trip", { idx: 0, count: 2 });
      s.add("cover", "Design the album cover", { idx: 1, count: 2 });
      await s.beat();
      s.step("photos", "search_files", { path: "~/Pictures/Japan 2026", pattern: "*.heic" }, { preview: "Find the trip photos", result: "212 photos" });
      s.step("cover", "image_generate", { prompt: "minimal album cover, Mount Fuji at dawn" }, { preview: "Draft a cover", result: "cover-draft.png" });
      await s.beat();
      const asking = s.ask("photos", "I found 212 photos from the trip. Should I keep only the ones with people in them, or the landscapes too?", ["Only people", "Landscapes too"]);
      const designer = (async () => {
        await s.beat();
        s.step("cover", "image_edit", { path: "cover-draft.png", edit: "add the title “Japan 2026”" }, { preview: "Add the title", result: "cover.png" });
        await s.beat();
        s.finish("cover", "done", "The cover is ready: Mount Fuji at dawn with “Japan 2026” in white.");
      })();
      const [answer] = await Promise.all([asking, designer]);
      await s.beat();
      s.step("photos", "copy_files", { to: "~/Pictures/Album" }, { preview: answer ? `Keeping: ${answer}` : "Keeping the best of both", result: "Copied 48 photos" });
      await s.beat();
      s.finish("photos", "done", `Picked 48 photos (${answer ?? "people and landscapes"}).`);
      return { text: `The album is ready: 48 photos (${answer ?? "people and landscapes"}) and a cover with Mount Fuji at dawn. It’s in ~/Pictures/Album.` };
    },
  };

  /** "helpers stop": you stop one helper (and its sub-helper), then Vixi restarts: the run ends interrupted, offering Resume. */
  const STOPPED: Scenario = {
    title: "Tidy up the Downloads folder",
    intro: "I’ll tidy this up with three helpers.\n\n",
    tasks: [{ goal: "Sort the Downloads folder by file type" }, { goal: "Find duplicate files" }, { goal: "Delete log files older than 30 days" }],
    async play(s) {
      s.add("sort", "Sort the Downloads folder by file type", { idx: 0, count: 3 });
      s.add("dupes", "Find duplicate files", { idx: 1, count: 3 });
      s.add("logs", "Delete log files older than 30 days", { idx: 2, count: 3 });
      await s.beat();
      s.step("sort", "terminal", { command: "ls ~/Downloads | wc -l" }, { preview: "Count the files", result: "1,284 files" });
      s.step("dupes", "terminal", { command: "find ~/Downloads -type f -size +1M" }, { preview: "List the big files", result: "311 files over 1 MB" });
      s.step("logs", "terminal", { command: "find ~/Downloads -name '*.log' -mtime +30" }, { preview: "Find old logs", result: "88 log files" });
      await s.beat();
      s.add("logs.zip", "Zip the logs before deleting them", { parent: "logs" });
      s.step("logs.zip", "terminal", { command: "zip -q old-logs.zip *.log" }, { preview: "Zip the logs" });
      s.add("dupes.big", "Hash the files over 100 MB", { parent: "dupes" });
      s.step("dupes.big", "terminal", { command: "shasum -a 256 $(find ~/Downloads -size +100M)" }, { preview: "Hash the big files" });
      await s.beat();
      s.stop("logs");
      s.notice("info", "You stopped “Delete log files older than 30 days” and its helper.");
      s.step("sort", "terminal", { command: "mkdir -p ~/Downloads/{Images,Documents,Installers,Archives}" }, { preview: "Make the folders" });
      await s.beat();
      s.step("sort", "terminal", { command: "mv ~/Downloads/*.png ~/Downloads/Images/" }, { preview: "Move the images" });
      s.step("dupes.big", "terminal", { command: "sort hashes.txt | uniq -d -w 64" }, { preview: "Compare the hashes" });
      await s.beat();
      s.notice("warn", "Vixi restarted while your helpers were working. Resume to pick up where they left off.");
      return { status: "interrupted", text: "Vixi restarted while my helpers were working, so they stopped partway. Nothing is lost: tap Resume and they’ll pick up where they left off." };
    },
  };

  /* ---------------- routes ---------------- */
  const memberRow = (m: Mem): SwarmMember => ({
    run_id: m.run_id, id: m.id, kind: m.kind, parent_id: m.parent_id, session_id: m.session_id, goal: m.goal, node: m.node, status: m.status,
    model: m.model, depth: m.depth, started_at: m.started_at, finished_at: m.finished_at, tool_count: m.tool_count, cost_usd: m.cost_usd,
    input_tokens: m.input_tokens, output_tokens: m.output_tokens, summary: m.summary, result: m.result ?? null, board_item: m.board_item ?? null,
    tier: m.tier ?? null, resume_of: m.resume_of ?? null, waiting_on: m.waiting_on ?? null, step: stepLabel(m),
    current_tool: m.status === "running" && m.open ? { name: m.open.name, args: m.open.args, preview: m.open.preview } : null,
  });
  const snapshot = (r: RunRec): SwarmRunSnapshot => ({
    run: { ...r.run },
    members: [...r.members.values()].map(memberRow),
    board: [...r.board.values()],
    messages: r.messages.slice(-100).map(wire),
    notices: r.notices.slice(-20),
    screens: { ...r.screens },
    approvals: [...r.asks.values()].filter((a) => a.kind === "approval").map((a) => a.approval!),
  });
  const transcript = (m: Mem, after: string | null) => {
    const all: Row[] = [{ role: "user", content: m.goal, timestamp: Number(m.started_at ?? now()) }, ...m.rows];
    const from = after && /^\d+$/.test(after) ? Math.min(Number(after), all.length) : 0;
    const live = liveText(m);
    return { session_id: m.session_id, messages: all.slice(from), cursor: String(all.length), source: "gateway", live_text: live || null, status: m.status, truncated: false };
  };
  const CHOICES: Record<string, "once" | "session" | "deny"> = { once: "once", session: "session", deny: "deny", approve: "once", approved: "once", allow: "once", always: "session" };

  return {
    play,
    script,
    /** The root's first words before the helpers start (streamed by server.ts). */
    intro(message: string): string {
      const id = RESUME.exec(message)?.[1];
      return id && runs.has(id) ? "Picking up where my helpers left off.\n\n" : scenarioFor(message).intro;
    },
    /** `POST /v1/runs/<chat run>/approval` for a helper's ask raised in that turn (§14.1: it keeps working). */
    resolveChatApproval(userId: string, chatRunId: string, requestId: string, choice: string): boolean {
      const c = CHOICES[choice.toLowerCase()];
      if (!c) return false;
      for (const r of runs.values()) if (r.userId === userId && r.chatRunId === chatRunId && r.asks.has(requestId)) return settleApproval(r, requestId, c, "chat");
      return false;
    },
    async handle(req: http.IncomingMessage, res: http.ServerResponse, inner: string, url: URL, userId: string): Promise<boolean> {
      const cards = inner.match(/^\/hermes-cloud\/sessions\/([^/]+)\/approvals$/);
      if (cards && (req.method ?? "GET") === "GET") { d.json(res, 200, { cards: journal.get(`${userId}:${decodeURIComponent(cards[1]!)}`) ?? [] }); return true; }
      if (!inner.startsWith("/hermes-cloud/swarm/")) return false;
      const p = inner.slice("/hermes-cloud/swarm".length);
      const m = req.method ?? "GET";
      let mm: RegExpMatchArray | null;
      const own = (rid: string) => { const r = runs.get(decodeURIComponent(rid)); return r && r.userId === userId ? r : null; };
      if (p === "/runs" && m === "GET") {
        const sid = url.searchParams.get("session") ?? "";
        const list = (bySession.get(sid) ?? []).map((x) => runs.get(x)!).filter((r) => r.userId === userId).map((r) => r.run).reverse();
        d.json(res, 200, { runs: list });
        return true;
      }
      if (p === "/asks" && m === "GET") {
        const asks = [...runs.values()].filter((r) => r.userId === userId).flatMap((r) => [...r.asks.values()].map((a) => a.ask)).sort((a, b) => Number(a.at) - Number(b.at));
        d.json(res, 200, { asks });
        return true;
      }
      if ((mm = p.match(/^\/members\/([^/]+)\/transcript$/)) && m === "GET") {
        const r = own(url.searchParams.get("run") ?? "");
        const mem = r?.members.get(decodeURIComponent(mm[1]!));
        if (!mem) { d.err(res, 404, "not_found", "No such helper."); return true; }
        d.json(res, 200, transcript(mem, url.searchParams.get("after")));
        return true;
      }
      if ((mm = p.match(/^\/sessions\/([^/]+)\/watch$/))) {
        d.json(res, 200, { ok: true, watching: m === "POST" });
        return true;
      }
      if (!(mm = p.match(/^\/runs\/([^/]+)(\/.*)?$/))) return false;
      const r = own(mm[1]!);
      if (!r) { d.err(res, 404, "not_found", "No such run."); return true; }
      const sub = mm[2] ?? "";
      if (!sub && m === "GET") { d.json(res, 200, snapshot(r)); return true; }
      if (!sub && m === "PATCH") {
        const b = await d.body(req);
        if (typeof b.budget_usd === "number") r.run.budget_usd = b.budget_usd;
        d.json(res, 200, { ok: true, run: r.run });
        return true;
      }
      if (sub === "/stop" && m === "POST") { const stopped = halt(r); d.json(res, 200, { ok: true, members: stopped, gateway: true, pending: 0 }); return true; }
      if (sub === "/resume" && m === "POST") {
        const chat = r.run.status === "interrupted" && d.resume ? d.resume(r.userId, r.sessionId, `[VIXI RESUME] Continue the helpers of swarm ${r.run.id}.`) : null;
        if (!chat) { d.json(res, 200, { ok: true, started: false }); return true; }
        d.json(res, 202, { ok: true, started: true, chat_run_id: chat });
        return true;
      }
      if (sub === "/approvals" && m === "POST") {
        const b = await d.body(req);
        const rid = String(b.request_id ?? "").trim();
        const c = CHOICES[String(b.choice ?? "").trim().toLowerCase()];
        if (!rid || !c) { d.err(res, 400, "invalid", "request_id and choice (once|session|deny) are required"); return true; }
        if (!settleApproval(r, rid, c, "swarm")) { d.err(res, 404, "not_pending", "That approval is no longer waiting."); return true; }
        d.json(res, 200, { ok: true, resolved: 1 });
        return true;
      }
      if ((mm = sub.match(/^\/members\/([^/]+)\/(stop|steer|watch)$/))) {
        const mid = decodeURIComponent(mm[1]!);
        const mem = r.members.get(mid);
        if (!mem) { d.err(res, 404, "not_found", "No such helper in this run."); return true; }
        if (mm[2] === "watch" && (m === "POST" || m === "DELETE")) {
          if (m === "POST") { watch(r, mid); d.json(res, 200, { ok: true, ttl_s: 20 }); } else { r.watches.delete(mid); d.json(res, 200, { ok: true }); }
          return true;
        }
        if (m !== "POST") return false;
        if (mm[2] === "stop") {
          const stopped = stopSubtree(r, mid);
          if (stopped.length) notice(r, "info", `You stopped “${mem.goal}”${stopped.length > 1 ? ` and ${stopped.length - 1} of its helpers` : ""}.`);
          poke(r);
          d.json(res, 200, { ok: true, members: stopped });
          return true;
        }
        const text = String((await d.body(req)).text ?? "").trim();
        if (!text) { d.err(res, 400, "invalid", "text is required"); return true; }
        // §14.4: a member that already finished never gets it (the app offers the main chat instead).
        if (!isActive(mem)) { d.err(res, 409, "finished", "That helper already finished."); return true; }
        const msg = mail(r, { from_id: "user", to_id: mid, kind: "steer", body: text, read_at: now() });
        mem.inbox.push(text);
        mem.rows.push({ role: "user", content: text, timestamp: now() });
        if (mem.status === "running") setTyping(mem, `Got your note: “${clip(text, 120)}”. I’ll do that next.`);
        poke(r);
        d.json(res, 200, { ok: true, message: wire(msg), live: true, delivered: true });
        return true;
      }
      if (sub === "/answer" && m === "POST") {
        const b = await d.body(req);
        const qid = Number(b.message_id);
        const q = r.messages.find((x) => x.id === qid && x.kind === "question");
        if (!q) { d.err(res, 404, "not_found", "No such question."); return true; }
        const a = r.asks.get(`q:${qid}`);
        if (!a || a.outcome) { d.err(res, 409, "answered", "That question was already answered."); return true; }
        const text = String(b.text ?? "").trim();
        if (!text) { d.err(res, 400, "invalid", "text is required"); return true; }
        Object.assign(a, { outcome: "answered", answer: text, choice: clip(text, 100) });
        r.asks.delete(a.requestId);
        q.read_at = now();
        const msg = mail(r, { from_id: "user", to_id: q.from_id, kind: "answer", body: text, reply_to: qid });
        askDone(r, a, "user");
        poke(r);
        d.json(res, 200, { ok: true, message: wire(msg) });
        return true;
      }
      if (sub === "/messages" && m === "POST") {
        const b = await d.body(req);
        const msg = mail(r, { from_id: "user", to_id: String(b.to ?? "root"), kind: "text", body: String(b.text ?? "") });
        d.json(res, 200, { ok: true, messages: [wire(msg)] });
        return true;
      }
      return false;
    },
  };
}
