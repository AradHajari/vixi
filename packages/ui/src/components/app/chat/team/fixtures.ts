// Fixture scenes for the helper tree, helper chats and helper asks (docs/handoffs/subagent-tree/ui.md §10.2): every state
// in seconds, no instance. A scene is a timed list of REAL wire events (docs/SWARM.md §6, §14): the chat stream events the
// page folds into the root turn and the swarm store, plus the person's account events (§14.2 `swarm.event`, `swarm.ask`,
// `swarm.ask.done`). Fed through the real reducers, so the harness and the render tests exercise them too. Plus per-helper
// transcripts and a fake `client.swarm` that answers from the scene and records every call. Test/harness only: nothing in
// the app imports this file.
import {
  applySwarmAsk, applySwarmAskDone, applySwarmEvent, emptySwarm, isSwarmApprovalEvent, memberKey, toChatEvent,
  type MemberKey, type SwarmAsk, type SwarmState, type UiSwarmRun,
} from "@hermes/client";
import {
  isSwarmEventType,
  type SwarmApproval, type SwarmMember, type SwarmMemberKind, type SwarmMemberStatus, type SwarmPathStep, type SwarmRunSnapshot,
  type SwarmRunStatus, type SwarmTranscriptReply, type SwarmWaitingOn, type SwarmWireMessage,
} from "@hermes/protocol";
import { shapeApprovalRequest } from "@hermes/protocol";
import { applyChatEvent, type UiMessage } from "../../../../lib/chat";

/* ---------------- wire events ---------------- */

/** `chat`: the chat stream (and journal) of the root session. `account`: the person's socket (§14.2). */
export interface WireEvent { at: number; ch: "chat" | "account"; type: string; data: Record<string, unknown> }

/** Where an event goes on the page (the same split chat.tsx makes). */
export function routeOf(e: Pick<WireEvent, "ch" | "type">): { swarm: boolean; turn: boolean } {
  if (e.ch === "account") return { swarm: true, turn: false };
  if (isSwarmEventType(e.type)) return { swarm: true, turn: false };
  if (isSwarmApprovalEvent(e.type)) return { swarm: true, turn: true };
  return { swarm: false, turn: true };
}

/** Folds one account event (§14.2) into swarm state: `swarm.event` carries a stream event, `swarm.ask(.done)` the asks. */
export function applyAccountEvent(s: SwarmState, sid: string, type: string, data: Record<string, unknown>, now = Date.now()): SwarmState {
  if (data.sessionId !== sid) return s;
  if (type === "swarm.event") {
    const ev = (data.event ?? {}) as Record<string, unknown>;
    return typeof ev.type === "string" ? applySwarmEvent(s, ev.type, ev, now) : s;
  }
  if (type === "swarm.ask") return applySwarmAsk(s, data.ask as SwarmAsk, now);
  if (type === "swarm.ask.done") return applySwarmAskDone(s, data as unknown as Parameters<typeof applySwarmAskDone>[1], now);
  return s;
}

/* ---------------- the script builder ---------------- */

const wireOf = ({ at: _at, ...m }: SwarmWireMessage & { at: number }): SwarmWireMessage => m;

export interface MemberSpec { id: string; goal: string; parent?: string | null; node?: string | null; tier?: string | null; kind?: SwarmMemberKind }
type Row = { role: string; content: unknown; timestamp: number; at: number; tool_calls?: unknown; tool_call_id?: string; display_kind?: string };
interface MemberRec extends MemberSpec {
  depth: number; session: string; status: SwarmMemberStatus; tools: number; cost: number; started: number; index: number;
  rows: Row[]; live: Array<{ at: number; text: string }>; summary: string | null; finished: number | null; waiting: SwarmWaitingOn | null;
}
export interface ScriptOpts { sid: string; runId: string; chatRunId: string; callId: string; title: string; base: number; budget?: number | null }

/**
 * Builds a scene's events in time order with the instance's own shapes. Times are ms from the scene start; payload times
 * are epoch seconds from `base` (so elapsed timers read naturally).
 */
export class SceneScript {
  readonly events: WireEvent[] = [];
  readonly members = new Map<string, MemberRec>();
  readonly asks = new Map<string, { mid: string; kind: "approval" | "question"; open: boolean; messageId?: number }>();
  t = 0;
  private calls = 0;
  private msgs = 0;
  private spent = 0;
  runStatus: SwarmRunStatus = "running";
  /** The id of the last `mail` sent. */
  lastMessage = 0;
  readonly messages: Array<SwarmWireMessage & { at: number }> = [];

  constructor(readonly o: ScriptOpts) {}

  at(ms: number) { this.t = ms; return this; }
  wait(ms: number) { this.t += ms; return this; }
  private sec(t = this.t) { return (this.o.base + t) / 1000; }
  private push(type: string, data: Record<string, unknown>, ch: WireEvent["ch"] = "chat", at = this.t) {
    this.events.push({ at, ch, type, data });
  }
  /** Stable time order (events pushed for a later time, like a tool's result, land in place). */
  sorted(): WireEvent[] { return this.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.at - b.e.at || a.i - b.i).map((x) => x.e); }

  private env() { return { swarm_run_id: this.o.runId, run_id: this.o.chatRunId, message_id: `msg_${this.o.chatRunId}` }; }
  private fields(m: MemberRec) {
    return {
      ...this.env(), member_id: m.id, subagent_id: m.id, goal: m.goal, node: m.node ?? null, parent_id: m.parent ?? null,
      depth: m.depth, child_session_id: m.session, model: "gemini-4-carbon", task_index: m.index,
    };
  }
  /** The asker's place in the tree: the root chat's helper first, the member last (§14.1). */
  path(mid: string): SwarmPathStep[] {
    const out: SwarmPathStep[] = [];
    let m = this.members.get(mid);
    const seen = new Set<string>();
    while (m && !seen.has(m.id)) { seen.add(m.id); out.unshift({ member_id: m.id, goal: m.goal, node: m.node ?? null }); m = m.parent ? this.members.get(m.parent) : undefined; }
    return out;
  }
  private m(mid: string): MemberRec {
    const m = this.members.get(mid);
    if (!m) throw new Error(`fixtures: no member ${mid}`);
    return m;
  }

  /** `swarm.run` (status/spend; `member` = the member that changed, §6/§14.3). */
  run(status: SwarmRunStatus = this.runStatus, member?: MemberRec | null) {
    this.runStatus = status;
    const n = [...this.members.values()].filter((x) => x.kind !== "root").length;
    this.push("swarm.run", {
      ...this.env(), title: this.o.title, status, budget_usd: this.o.budget ?? 0.5, spent_usd: Math.round(this.spent * 1000) / 1000, members_count: n,
      created_at: this.sec(0), call_id: this.o.callId, root_session_id: this.o.sid,
      ...(member ? { member: {
        id: member.id, kind: member.kind ?? "child", status: member.status, goal: member.goal, node: member.node ?? null, parent_id: member.parent ?? null,
        depth: member.depth, cost_usd: member.cost, step: null, tier: member.tier ?? null, waiting_on: member.waiting,
      } } : {}),
    });
    return this;
  }

  /** A helper is created: `queued` (a `swarm.run` member row only) or started (`subagent.start`). */
  start(spec: MemberSpec, opts: { queued?: boolean; waitingOn?: SwarmWaitingOn } = {}) {
    const parent = spec.parent ? this.m(spec.parent) : null;
    const siblings = [...this.members.values()].filter((x) => (x.parent ?? null) === (spec.parent ?? null)).length;
    const m: MemberRec = {
      ...spec, parent: spec.parent ?? null, depth: parent ? parent.depth + 1 : 1, session: `ses_child_${spec.id.replace(/\W/g, "")}`,
      status: opts.queued ? "queued" : "running", tools: 0, cost: 0, started: this.t, index: siblings, rows: [], live: [], summary: null, finished: null,
      waiting: opts.waitingOn ?? null,
    };
    this.members.set(m.id, m);
    m.rows.push({ role: "user", content: m.goal, timestamp: this.sec(), at: this.t });
    if (opts.queued) this.run("running", m);
    else {
      this.push("subagent.start", { ...this.fields(m), task_count: siblings + 1, tool_name: "delegate_task", preview: m.goal });
      this.run("running", m);
    }
    return this;
  }
  /** A queued helper begins. */
  begin(mid: string) {
    const m = this.m(mid);
    m.status = "running"; m.waiting = null; m.started = this.t;
    this.push("subagent.start", { ...this.fields(m), tool_name: "delegate_task", preview: m.goal });
    this.run("running", m);
    return this;
  }

  /** One step: `subagent.tool` with its `tool_call_id`, then (after `doneMs`) `subagent.tool_done` unless `doneMs` is null. */
  tool(mid: string, name: string, args: Record<string, unknown>, opts: { preview?: string; doneMs?: number | null; error?: boolean; result?: string } = {}) {
    const m = this.m(mid);
    const id = `call_${m.id.replace(/\W/g, "")}_${++this.calls}`;
    m.tools += 1;
    m.cost = Math.round((m.cost + 0.004 + (this.calls % 5) * 0.001) * 1000) / 1000;
    this.spent += 0.004 + (this.calls % 5) * 0.001;
    this.push("subagent.tool", { ...this.fields(m), tool_name: name, args, preview: opts.preview ?? null, tool_call_id: id, tool_count: m.tools });
    m.rows.push({ role: "assistant", content: "", timestamp: this.sec(), at: this.t, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
    const doneMs = opts.doneMs === undefined ? 400 : opts.doneMs;
    if (doneMs !== null) {
      const at = this.t + doneMs;
      const result = opts.result ?? (opts.error ? "Error: the command exited with code 1" : "{\"ok\": true}");
      this.push("subagent.tool_done", { ...this.fields(m), tool_call_id: id, tool_name: name, is_error: !!opts.error, duration_ms: doneMs, preview: result.slice(0, 1024) }, "chat", at);
      m.rows.push({ role: "tool", tool_call_id: id, content: result, timestamp: this.sec(at), at });
    }
    return this;
  }
  /** Text the helper wrote (in its transcript). */
  say(mid: string, text: string) {
    const m = this.m(mid);
    m.rows.push({ role: "assistant", content: text, timestamp: this.sec(), at: this.t });
    return this;
  }
  /**
   * Text it is writing right now: `subagent.text` deltas (account `swarm.event` only, while watched; §14.3) with their
   * position: generation `liveGen` (a new one after each tool row, like the gateway's ring) and offset `at` in it.
   */
  typing(mid: string, text: string, everyMs = 250) {
    const m = this.m(mid);
    const parts = text.match(/[\s\S]{1,18}(\s|$)|[\s\S]{1,18}/g) ?? [text];
    parts.forEach((delta, i) => {
      const at = this.t + i * everyMs;
      const gen = liveGen(this, m, at);
      const off = m.live.filter((x) => liveGen(this, m, x.at) === gen).reduce((n, x) => n + x.text.length, 0);
      m.live.push({ at, text: delta });
      this.push("swarm.event", { sessionId: this.o.sid, event: { type: "subagent.text", ...this.fields(m), delta, seq: m.live.length, gen, at: off } }, "account", at);
    });
    this.t += parts.length * everyMs;
    return this;
  }
  /** What a waiting member waits for (`swarm.run.member.waiting_on`); null = working again. */
  waitOn(mid: string, w: SwarmWaitingOn | null) {
    const m = this.m(mid);
    m.waiting = w;
    m.status = w ? "waiting" : "running";
    this.run("running", m);
    return this;
  }
  /** A helper's approval ask: `approval.request` with `swarm{}` (§14.1) on the chat stream + account `swarm.ask`. */
  ask(mid: string, a: { requestId: string; command: string; description: string; sensitive?: boolean; timerS?: number | null }) {
    const m = this.m(mid);
    const path = this.path(mid);
    const timer = a.timerS ? this.sec() + a.timerS : null;
    this.asks.set(a.requestId, { mid, kind: "approval", open: true });
    // The edge shapes every approval.request on the chat stream (services/edge/src/sse-approval.ts): sensitive, kind, what, hold.
    this.push("approval.request", shapeApprovalRequest({
      run_id: this.o.chatRunId, request_id: a.requestId, command: a.command,
      description: `Helper “${m.goal}”${m.node ? ` on ${m.node}` : ""}: ${a.description}`, choices: ["once", "session", "deny"], execution_generation: 1,
      ...(a.sensitive !== undefined ? { sensitive: a.sensitive } : {}), ...(timer ? { timer_ends_at: timer } : {}),
      swarm: { run_id: this.o.runId, member_id: m.id, goal: m.goal, node: m.node ?? null, child_session_id: m.session, path, depth: m.depth, parent_id: m.parent ?? null },
    }));
    const ask: SwarmAsk = {
      session_id: this.o.sid, request_id: a.requestId, kind: "approval", swarm_run_id: this.o.runId, member_id: m.id, path, goal: m.goal, node: m.node ?? null,
      command: a.command, description: a.description, ...(a.sensitive !== undefined ? { sensitive: a.sensitive } : {}), chat_run_id: this.o.chatRunId,
      timer_ends_at: timer, at: this.sec(),
    };
    this.push("swarm.ask", { sessionId: this.o.sid, ask }, "account");
    this.waitOn(mid, { kind: "approval", detail: a.command });
    return this;
  }
  /** The ask is settled (here or anywhere): `approval.responded` on the root stream + account `swarm.ask.done`. */
  answered(requestId: string, choice: "once" | "session" | "deny", via = "swarm") {
    const ask = this.asks.get(requestId);
    if (!ask) throw new Error(`fixtures: no ask ${requestId}`);
    ask.open = false;
    const m = this.m(ask.mid);
    this.push("approval.responded", { run_id: this.o.chatRunId, request_id: requestId, choice, via, swarm: { run_id: this.o.runId, member_id: m.id } });
    this.push("swarm.ask.done", { sessionId: this.o.sid, requestId, outcome: choice === "deny" ? "denied" : "allowed", choice, via }, "account");
    this.waitOn(ask.mid, null);
    return this;
  }
  /** A helper asks the person (`ask_user`): `swarm.message` kind question to `user` + account `swarm.ask` (kind question). */
  question(mid: string, body: string, options: string[]) {
    const m = this.m(mid);
    const id = ++this.msgs;
    const msg: SwarmWireMessage & { at: number } = { id, swarm_run_id: this.o.runId, from: m.id, to: "user", kind: "question", body, ref: null, created_at: this.sec(), read_at: null, reply_to: null, meta: { options, goal: m.goal }, at: this.t };
    this.messages.push(msg);
    this.push("swarm.message", { ...this.env(), message: wireOf(msg) });
    const requestId = `q:${this.o.runId}:${id}`;
    this.asks.set(requestId, { mid, kind: "question", open: true, messageId: id });
    const ask: SwarmAsk = { session_id: this.o.sid, request_id: requestId, kind: "question", swarm_run_id: this.o.runId, member_id: m.id, path: this.path(mid), goal: m.goal, node: m.node ?? null, description: body, message_id: id, options, at: this.sec() };
    this.push("swarm.ask", { sessionId: this.o.sid, ask }, "account");
    this.waitOn(mid, { kind: "answer", detail: body.slice(0, 80) });
    return this;
  }
  /** Mail between members (or from the person: a steer). */
  mail(from: string, to: string, body: string, kind: SwarmWireMessage["kind"] = "text", replyTo: number | null = null) {
    const id = ++this.msgs;
    const msg: SwarmWireMessage & { at: number } = { id, swarm_run_id: this.o.runId, from, to, kind, body, ref: null, created_at: this.sec(), read_at: null, reply_to: replyTo, meta: {}, at: this.t };
    this.messages.push(msg);
    this.push("swarm.message", { ...this.env(), message: wireOf(msg) });
    if (kind === "steer" && this.members.has(to)) this.m(to).rows.push({ role: "user", content: body, display_kind: "steer", timestamp: this.sec(), at: this.t });
    this.lastMessage = id;
    return this;
  }
  /** The member ends (`subagent.complete`, upstream statuses). */
  complete(mid: string, status: "done" | "failed" | "stopped" | "interrupted", summary: string, result?: Record<string, unknown>) {
    const m = this.m(mid);
    m.status = status; m.summary = summary; m.finished = this.t; m.waiting = null;
    if (status === "done" || status === "failed") m.rows.push({ role: "assistant", content: summary, timestamp: this.sec(), at: this.t });
    this.push("subagent.complete", {
      ...this.fields(m), status: status === "done" ? "completed" : status === "failed" ? "error" : "interrupted", summary,
      cost_usd: m.cost, input_tokens: 1800 * (m.tools + 1), output_tokens: 220 * (m.tools + 1), tool_count: m.tools,
      duration_seconds: Math.round((this.t - m.started) / 100) / 10, ...(result ? { result } : {}),
    });
    if (status === "stopped") this.run(this.runStatus, m);
    return this;
  }
  /** Member ids under `mid` (its whole subtree, `mid` first). */
  subtree(mid: string): string[] {
    const out = [mid];
    for (let i = 0; i < out.length; i++) for (const m of this.members.values()) if (m.parent === out[i] && !out.includes(m.id)) out.push(m.id);
    return out;
  }

  /* ---- the root turn (chat stream events the root bubble is built from) ---- */
  rootStart(intro: string) {
    const env = { run_id: this.o.chatRunId, message_id: `msg_${this.o.chatRunId}` };
    this.push("run.started", { run_id: this.o.chatRunId, session_id: this.o.sid });
    this.push("message.started", { message: { id: env.message_id, role: "assistant" } });
    this.push("assistant.delta", { ...env, delta: intro });
    this.push("tool.started", { ...env, tool_call_id: this.o.callId, tool_name: "delegate_task", preview: this.o.title, args: { run_title: this.o.title, tasks: [] } });
    this.run("running");
    return this;
  }
  rootEnd(text: string, ok = true) {
    const env = { run_id: this.o.chatRunId, message_id: `msg_${this.o.chatRunId}` };
    this.push(ok ? "tool.completed" : "tool.failed", { ...env, tool_call_id: this.o.callId, tool_name: "delegate_task", preview: null, ...(ok ? {} : { error: "stopped" }) });
    this.push("assistant.delta", { ...env, delta: `\n\n${text}` });
    this.push("assistant.completed", { ...env, completed: true });
    this.push("run.completed", { ...env, completed: true });
    return this;
  }
}

/* ---------------- transcripts, snapshots ---------------- */

/** The live-text generation at time `t` (§14.3): it restarts at each tool row before `t` (as the gateway's ring does). */
function liveGen(s: SceneScript, m: { rows: Array<{ role: string; at: number; tool_calls?: unknown }> }, t: number): number {
  const last = Math.max(-1, ...m.rows.filter((r) => r.at < t && (r.role === "tool" || Array.isArray(r.tool_calls))).map((r) => r.at));
  return s.o.base + 1 + last;
}

/** A helper's transcript at time `t` (§14.3 `GET members/<mid>/transcript`), `after` = a cursor from an earlier reply. */
export function transcriptAt(s: SceneScript, mid: string, t: number, after?: string | null): SwarmTranscriptReply | null {
  const m = s.members.get(mid);
  if (!m || m.started > t) return null;
  const rows = m.rows.filter((r) => r.at <= t);
  const from = after ? Number(after) || 0 : 0;
  const lastTool = Math.max(-1, ...rows.filter((r) => r.role === "tool" || Array.isArray(r.tool_calls)).map((r) => r.at));
  const finished = m.finished !== null && m.finished <= t;
  const live = finished ? "" : m.live.filter((x) => x.at <= t && x.at > lastTool).map((x) => x.text).join("");
  return {
    session_id: m.session,
    messages: rows.slice(from).map(({ at: _at, ...r }) => r),
    cursor: String(rows.length),
    source: "gateway",
    live_text: live || null,
    // Its position: the whole generation so far (the ring holds it all), none once it finished.
    live_gen: finished ? null : s.o.base + 1 + lastTool,
    live_end: finished ? 0 : live.length,
    status: finished ? m.status : (m.waiting ? "waiting" : m.status === "queued" && m.started > t ? "queued" : "running"),
  };
}

/** The run snapshot (`GET runs/<id>`) matching a folded state: what a reload of that moment would read. */
export function snapshotOf(run: UiSwarmRun, s: SceneScript, t: number): SwarmRunSnapshot {
  const sec = (ms: number | null) => (ms === null ? null : ms / 1000);
  const members: SwarmMember[] = Object.values(run.members).map((m) => ({
    run_id: run.id, id: m.id, kind: m.kind, parent_id: m.parentId, session_id: m.sessionId, goal: m.goal, node: m.node, status: m.status, model: m.model,
    depth: m.depth + 1, started_at: sec(m.startedAt), finished_at: sec(m.finishedAt), tool_count: m.toolCount, cost_usd: m.costUsd,
    input_tokens: m.inputTokens, output_tokens: m.outputTokens, summary: m.summary, tier: m.tier, waiting_on: m.waitingOn,
    current_tool: m.steps.length && m.status === "running" ? { name: m.steps[m.steps.length - 1]!.name, args: m.steps[m.steps.length - 1]!.args } : null,
  }));
  const approvals: SwarmApproval[] = run.approvals.map(({ at: _a, live: _l, ...a }) => a);
  return {
    run: { id: run.id, root_session_id: s.o.sid, title: run.title, status: run.status, created_at: s.o.base / 1000, updated_at: (s.o.base + t) / 1000, budget_usd: run.budgetUsd, spent_usd: run.spentUsd, call_id: run.callId },
    members, board: Object.values(run.board), messages: s.messages.filter((x) => x.at <= t).map(({ at: _at, ...m }) => m), approvals, notices: [], screens: {},
  };
}

/* ---------------- scenes ---------------- */

export const TEAM_SCENE_IDS = [
  "idle", "starting", "running", "needs-you", "approval-path", "question", "helper-chat", "helper-asks", "answered-elsewhere",
  "coder", "coder-chat", "done", "failed", "stopped", "deep", "long-names", "many", "helper-composer", "helper-done", "unavailable", "live",
] as const;
export type TeamSceneId = (typeof TEAM_SCENE_IDS)[number];

export interface TeamScene {
  id: TeamSceneId;
  /** The screenshot matrix row (ui.md §10.3). */
  matrix: string;
  title: string;
  sid: string;
  /** The person's message that started the turn. */
  user: string;
  /** No helpers at all (S1): the script is empty and the turn is a plain answer. */
  answer?: string;
  script: SceneScript;
  events: WireEvent[];
  /** ms: the scene's last event (static shots render at this time unless `?t=`). */
  end: number;
  /** The chat on screen (a helper's key), else the main chat. */
  focus?: MemberKey;
}

const SID = "ses_team_harness";
export const RUN = "run_a1b2c3d4e5f6";
const CHAT_RUN = "chatrun_7f3e2a";
const CALL = "call_delegate_1";
export const helperKey = (mid: string, runId = RUN) => memberKey(runId, mid);

/** The shared story: getting a release ready on a Mac mini and a Windows PC, with a third helper reading the changelog. */
function base(now: number, title = "Get version 1.4 ready to ship") {
  return new SceneScript({ sid: SID, runId: RUN, chatRunId: CHAT_RUN, callId: CALL, title, base: now });
}
const INTRO = "I’ll split this up: one helper builds and tests on your Mac mini, one tests the Windows build, and one reads the changelog.";
const ASK = "Get version 1.4 ready to ship: build and test it on my Mac and the Windows PC, and check the changelog";
const RM = { requestId: "apr_rm_build", command: "rm -rf ./build", description: "recursive delete" };

/** Helpers A (Mac), B (Windows), C (changelog) with their first sub-helpers; `upto` = how far the story goes. */
function story(s: SceneScript, upto: "start" | "tree" | "live") {
  s.at(0).rootStart(INTRO);
  s.at(300).start({ id: "mac", goal: "Build and test on the Mac mini", node: "Mac mini", tier: "smart" });
  if (upto === "start") return s;
  s.at(420).start({ id: "pc", goal: "Test the Windows build", node: "Windows PC" })
    .at(540).start({ id: "notes", goal: "Check the changelog for breaking changes" })
    .at(800).tool("mac", "terminal", { command: "pnpm build" }, { preview: "pnpm build", doneMs: 1500, result: "built in 41.2 s: build/app-1.4.0.zip (48 MB)" })
    .at(900).tool("notes", "web_search", { query: "react native 0.82 breaking changes" }, { doneMs: 700 })
    .at(1000).waitOn("pc", { kind: "mail", detail: "the build from Build and test on the Mac mini" })
    .at(1700).start({ id: "notes.read", goal: "Read the React Native 0.82 changelog", parent: "notes" })
    .at(1800).tool("notes.read", "web_extract", { urls: ["https://github.com/facebook/react-native/releases"] }, { doneMs: 900 })
    .at(2400).start({ id: "mac.ui", goal: "Run the UI tests on the Mac mini", parent: "mac", node: "Mac mini" })
    .at(2500).tool("mac.ui", "terminal", { command: "pnpm test:ui --reporter=line" }, { preview: "pnpm test:ui", doneMs: null })
    .at(2600).mail("mac", "pc", "Build ready: build/app-1.4.0.zip. Start the Windows tests.")
    .at(2650).waitOn("pc", null)
    .at(2700).tool("pc", "node_run", { command: "Expand-Archive app-1.4.0.zip; .\\VixiTest.exe --ui-tests", node: "Windows PC" }, { doneMs: null })
    .at(2900).say("notes.read", "Two changes matter: the new architecture is on by default, and Hermes is the only engine.")
    .complete("notes.read", "done", "Two breaking changes: the new architecture is on by default, and Hermes is the only engine.")
    .at(3100).start({ id: "mac.ui.flaky", goal: "Re-run the flaky login test until it passes or fails 3 times", parent: "mac.ui", node: "Mac mini" }, { queued: true, waitingOn: { kind: "slot", detail: "after the UI suite" } })
    .at(3200).start({ id: "mac.clean", goal: "Clean the old build folder before packaging", parent: "mac", node: "Mac mini" })
    .at(3300).tool("mac.clean", "terminal", { command: "du -sh ./build" }, { doneMs: 300, result: "1.2G\t./build" });
  if (upto === "tree") return s;
  return s;
}

type Factory = (now: number) => Omit<TeamScene, "events" | "end"> & { events?: WireEvent[]; end?: number };

const SCENES: Record<TeamSceneId, Factory> = {
  idle: (now) => {
    const s = base(now);
    s.at(0).rootStart("").events.length = 0;   // no swarm: a plain answer turn
    return { id: "idle", matrix: "S1", title: "No helpers", sid: SID, user: "What changed in version 1.4?", answer: "Version 1.4 adds the helper tree under the input, a chat for every helper, and approvals that show where they come from.", script: s };
  },
  starting: (now) => ({ id: "starting", matrix: "S2", title: "Root running, first helper starting", sid: SID, user: ASK, script: story(base(now), "start") }),
  running: (now) => ({ id: "running", matrix: "S3", title: "3-level tree, live", sid: SID, user: ASK, script: story(base(now), "tree").at(3400).start({ id: "mail", goal: "Draft the release announcement email" }, { queued: true, waitingOn: { kind: "children", detail: "the test results" } }) }),
  // code_delegate (software factory): an external coding agent is a member of the same tree, its approval the same card.
  coder: (now) => ({ id: "coder", matrix: "S4", title: "Claude Code delegation in the tree, approval waiting", sid: SID, user: ASK, script: story(base(now), "start")
    .at(500).start({ id: "coder:claude_code-1", goal: "claude_code: Fix the flaky login test and run the UI suite", node: "Mac mini" })
    .at(900).tool("coder:claude_code-1", "terminal", { command: "pnpm test:ui login.spec.ts" }, { doneMs: 700, result: "1 failed" })
    .at(1500).ask("coder:claude_code-1", { requestId: "apr_coder", command: "git commit -am 'fix login test'", description: "commit in the Mac mini worktree" }) }),
  // The member chat of a code_delegate member: what coder_feed.py writes from the node's coder.event stream (messages, command, diff, plan), an ask pinned.
  "coder-chat": (now) => ({ id: "coder-chat", matrix: "S4", title: "Claude Code member chat filling live, approval pinned", sid: SID, user: ASK, focus: helperKey("coder:claude_code-1"),
    script: story(base(now), "start")
      .at(500).start({ id: "coder:claude_code-1", goal: "claude_code: Fix the flaky login test and run the UI suite", node: "Mac mini" })
      .at(800).say("coder:claude_code-1", "I will run the login spec first, then fix the dirty flag that keeps Save disabled.")
      .at(900).tool("coder:claude_code-1", "terminal", { command: "pnpm test:ui login.spec.ts" }, { doneMs: 700, result: "1 failed: timeout waiting for Save" })
      .at(1500).tool("coder:claude_code-1", "patch", { path: "src/LoginForm.tsx" }, { doneMs: 500, result: "--- a/src/LoginForm.tsx\n+++ b/src/LoginForm.tsx\n@@ -41,3 +41,3 @@\n-  const [dirty, setDirty] = useState(true);\n+  const [dirty, setDirty] = useState(false);" })
      .at(2100).ask("coder:claude_code-1", { requestId: "apr_coder2", command: "git commit -am 'fix login test'", description: "commit in the Mac mini worktree" })
      .at(2300).typing("coder:claude_code-1", "Waiting for your answer before committing.") }),
  "needs-you": (now) => ({ id: "needs-you", matrix: "S4", title: "Depth-2 approval waiting", sid: SID, user: ASK, script: story(base(now), "tree").at(3600).ask("mac.clean", RM) }),
  "approval-path": (now) => {
    const s = story(base(now), "tree");
    s.at(3500).begin("mac.ui.flaky").tool("mac.ui.flaky", "terminal", { command: "pnpm test:ui login.spec.ts --repeat 3" }, { doneMs: 600, error: true, result: "1 of 3 runs failed: timeout waiting for Save" })
      .at(4200).ask("mac.ui.flaky", { requestId: "apr_push", command: "git push --force origin release/1.4", description: "force push to a shared branch", timerS: 45 });
    return { id: "approval-path", matrix: "S6", title: "Approval card with the path (depth 3)", sid: SID, user: ASK, script: s };
  },
  question: (now) => ({ id: "question", matrix: "S5", title: "A depth-1 helper asks a question", sid: SID, user: ASK, script: story(base(now), "tree").at(3600).question("pc", "The Windows build asks me to sign in. Should I use the test account, or skip the login tests on Windows?", ["Use the test account", "Skip the login tests"]) }),
  "helper-chat": (now) => {
    const s = story(base(now), "tree");
    s.at(3400).tool("mac.ui", "read_file", { path: "reports/ui/login.spec.ts.log" }, { doneMs: 200 })
      .at(3700).say("mac.ui", "13 of 15 passed so far. The login test timed out once waiting for the Save button.")
      .at(3800).typing("mac.ui", "Looking at why Save stays disabled after signing in: the form keeps its dirty flag from before the redirect, so I’ll check LoginForm.tsx next.");
    return { id: "helper-chat", matrix: "S7", title: "Depth-2 helper chat streaming", sid: SID, user: ASK, script: s, focus: helperKey("mac.ui") };
  },
  "helper-asks": (now) => {
    const s = story(base(now), "tree");
    s.at(3500).start({ id: "pc.install", goal: "Install the app from the zip", parent: "pc", node: "Windows PC" })
      .at(3600).ask("mac.clean", RM)
      .at(3900).ask("pc.install", { requestId: "apr_msi", command: "msiexec /i VixiTest-1.4.0.msi /qn", description: "installs software" });
    return { id: "helper-asks", matrix: "S8", title: "Helper chat: own ask inline + another helper's ask pinned", sid: SID, user: ASK, script: s, focus: helperKey("mac.clean") };
  },
  "answered-elsewhere": (now) => ({ id: "answered-elsewhere", matrix: "S9", title: "Approval answered on another screen", sid: SID, user: ASK, script: story(base(now), "tree").at(3600).ask("mac.clean", RM).at(5200).answered(RM.requestId, "once", "swarm") }),
  done: (now) => {
    const s = story(base(now), "tree");
    s.at(3600).ask("mac.clean", RM).at(4400).answered(RM.requestId, "once", "chat")
      .at(4600).tool("mac.clean", "terminal", { command: "rm -rf ./build" }, { doneMs: 200 }).wait(300).complete("mac.clean", "done", "Removed ./build (1.2 GB).")
      .at(4700).begin("mac.ui.flaky").tool("mac.ui.flaky", "terminal", { command: "pnpm test:ui login.spec.ts --repeat 3" }, { doneMs: 500 }).wait(600).complete("mac.ui.flaky", "done", "Passed 3 of 3 runs.")
      .at(5400).complete("mac.ui", "done", "14 of 15 UI tests passed. Save stays disabled after signing in.", { status: "partial", summary: "14 of 15 passed", findings: ["Save stays disabled after sign in (LoginForm.tsx)"], next_steps: ["Fix the Save button state"] })
      .at(5600).complete("mac", "done", "Built 1.4.0 and ran the UI tests: one failure, Save stays disabled after sign in.")
      .at(5800).complete("pc", "done", "All 15 UI tests passed on Windows 11.")
      .at(6000).complete("notes", "done", "No breaking change affects the login screen.")
      .run("done")
      .rootEnd("Here’s what the helpers found:\n\n- **Mac mini:** 14 of 15 UI tests passed. *Save* stays disabled after you sign in.\n- **Windows PC:** all 15 passed.\n- **Changelog:** nothing that touches the login screen.\n\nWant me to fix the Save button?");
    return { id: "done", matrix: "S10", title: "All done (results)", sid: SID, user: ASK, script: s };
  },
  failed: (now) => {
    const s = story(base(now), "tree");
    s.at(3500).start({ id: "pc.install", goal: "Install the app from the zip", parent: "pc", node: "Windows PC" })
      .at(3600).tool("pc.install", "node_run", { command: "msiexec /i VixiTest-1.4.0.msi /qn", node: "Windows PC" }, { doneMs: 900, error: true, result: "Installation failed: error 0x80070643" })
      .at(4600).complete("pc.install", "failed", "The installer failed with error 0x80070643 (a .NET runtime is missing).")
      .at(4800).complete("pc", "failed", "Could not install the Windows build, so no UI tests ran on Windows.");
    return { id: "failed", matrix: "S11", title: "Failed helper", sid: SID, user: ASK, script: s };
  },
  stopped: (now) => {
    const s = story(base(now), "tree");
    s.at(3600).complete("mac.clean", "stopped", "Stopped by you.")
      .at(3700).complete("pc", "interrupted", "Vixi restarted while this helper was working.")
      .at(3700).complete("mac.ui", "interrupted", "Vixi restarted while this helper was working.")
      .at(3700).complete("mac", "interrupted", "Vixi restarted while this helper was working.")
      .at(3700).complete("notes", "interrupted", "Vixi restarted while this helper was working.")
      .run("interrupted");
    return { id: "stopped", matrix: "S12", title: "Stopped + interrupted (Resume)", sid: SID, user: ASK, script: s };
  },
  deep: (now) => {
    const s = base(now, "Audit the checkout flow end to end");
    s.at(0).rootStart("I’ll go down the whole checkout path, one helper per layer.");
    const goals = ["Audit the checkout flow", "Check the payment step", "Trace the card form validation", "Read the Luhn check in card.ts", "Write a failing test for 15-digit Amex numbers"];
    goals.forEach((g, i) => {
      s.at(300 + i * 500).start({ id: `d${i + 1}`, goal: g, parent: i ? `d${i}` : null, node: i >= 3 ? "Mac mini" : null });
      s.wait(120).tool(`d${i + 1}`, i % 2 ? "read_file" : "web_search", i % 2 ? { path: `src/checkout/step-${i}.ts` } : { query: g }, { doneMs: i === goals.length - 1 ? null : 300 });
    });
    s.at(3000).start({ id: "d2b", goal: "Check the address step", parent: "d1" }).wait(200).complete("d2b", "done", "The address step is fine.");
    s.at(3200).start({ id: "d3b", goal: "Check the 3-D Secure redirect", parent: "d2" }, { queued: true, waitingOn: { kind: "slot", detail: "2 helpers at a time" } });
    return { id: "deep", matrix: "S13", title: "Deep tree (5 levels)", sid: SID, user: "Audit the checkout flow end to end and find why Amex cards fail", script: s, focus: undefined };
  },
  "long-names": (now) => {
    const s = base(now, "Localise the onboarding for Japan and Egypt");
    s.at(0).rootStart("Three helpers: one per market, one checking the copy length.");
    s.at(300).start({ id: "long", goal: "Rewrite every onboarding screen so that the copy fits on the smallest supported phone without truncation", node: "Windows PC" })
      .at(400).start({ id: "ja", goal: "日本向けのオンボーディング画面をすべて翻訳し、敬語の使い方と文字数の制限を確認する", parent: "long" })
      .at(500).start({ id: "ar", goal: "ترجمة جميع شاشات الترحيب إلى العربية والتأكد من اتجاه النص من اليمين إلى اليسار في كل مكان", parent: "long", node: "Mac mini" })
      .at(700).tool("long", "web_search", { query: "minimum supported phone width onboarding copy guidelines for small screens and dynamic type" }, { doneMs: null })
      .at(800).tool("ja", "read_file", { path: "apps/app-assets/messages/app/_parts/ja/onboarding.json" }, { doneMs: null })
      .at(900).tool("ar", "write_file", { path: "apps/app-assets/messages/app/_parts/ar/onboarding.json" }, { doneMs: null })
      .at(1200).ask("ar", { requestId: "apr_ar", command: "git commit -am \"ar: onboarding\" && git push origin feature/ar-onboarding-right-to-left-everywhere", description: "pushes to a remote branch" });
    return { id: "long-names", matrix: "S13", title: "Long names: 80 characters, CJK, Arabic RTL", sid: SID, user: "Localise the onboarding for Japan and Egypt", script: s };
  },
  many: (now) => {
    const s = base(now, "Check every product page for broken images");
    s.at(0).rootStart("I’ll split the 30 product pages across helpers.");
    for (let i = 1; i <= 30; i++) {
      s.at(200 + i * 60).start({ id: `p${i}`, goal: `Check product page ${i} for broken images`, ...(i % 7 === 0 ? { parent: `p${i - 1}` } : {}) });
      if (i % 3 === 0) s.wait(40).tool(`p${i}`, "browser_navigate", { url: `https://shop.example.com/p/${i}` }, { doneMs: null });
      if (i % 5 === 0) s.wait(80).complete(`p${i}`, "done", `Page ${i}: all 12 images load.`);
    }
    s.at(2400).question("p12", "Page 12 redirects to a login. Should I sign in with the test shop account?", ["Yes, sign in", "Skip it"]);
    return { id: "many", matrix: "S14", title: "Many helpers (30)", sid: SID, user: "Check every product page for broken images", script: s };
  },
  "helper-composer": (now) => {
    const s = story(base(now), "tree");
    s.at(3400).tool("mac.ui", "read_file", { path: "reports/ui/login.spec.ts.log" }, { doneMs: 200 })
      .at(3700).say("mac.ui", "13 of 15 passed so far.");
    return { id: "helper-composer", matrix: "S15", title: "Composer in helper mode", sid: SID, user: ASK, script: s, focus: helperKey("mac.ui") };
  },
  "helper-done": (now) => {
    const s = story(base(now), "tree");
    s.at(3500).complete("notes", "done", "No breaking change affects the login screen.", { status: "done", summary: "No breaking change affects the login screen.", findings: ["New architecture on by default (already on)", "Hermes-only engine: no change needed"] });
    return { id: "helper-done", matrix: "S16", title: "Finished helper (composer disabled)", sid: SID, user: ASK, script: s, focus: helperKey("notes") };
  },
  unavailable: (now) => ({ id: "unavailable", matrix: "S17", title: "Unavailable helper link", sid: SID, user: ASK, script: story(base(now), "tree"), focus: helperKey("gone_7f2") }),
  live: (now) => {
    const s = base(now, "Benchmark the app on every device");
    s.at(0).rootStart("Eight helpers, one per device and test.");
    const devs = ["Mac mini", "Windows PC", null, "Mac mini", null, "Windows PC", null, null];
    for (let i = 1; i <= 8; i++) s.at(150 * i).start({ id: `b${i}`, goal: ["Measure cold start", "Measure memory on Windows", "Profile the chat list", "Measure scroll jank", "Check bundle size", "Measure GPU use", "Compare with 1.3", "Write the summary table"][i - 1]!, node: devs[i - 1] ?? null });
    const tools: Array<[string, Record<string, unknown>]> = [["terminal", { command: "hyperfine 'open -W Vixi.app'" }], ["web_search", { query: "electron cold start benchmark" }], ["read_file", { path: "src/chat/list.tsx" }], ["terminal", { command: "pnpm bench:scroll" }], ["browser_navigate", { url: "https://bundlephobia.com" }]];
    for (let k = 0; k < 40; k++) {
      const i = (k % 8) + 1;
      const [n, a] = tools[k % tools.length]!;
      s.at(1400 + k * 220).tool(`b${i}`, n, a, { doneMs: 180 });
    }
    s.at(6000).complete("b5", "done", "Bundle: 2.1 MB gzip, 4% smaller than 1.3.").at(8000).complete("b2", "done", "Windows: 212 MB after 10 minutes.");
    return { id: "live", matrix: "rec", title: "8 helpers, 10 s of live updates", sid: SID, user: "Benchmark the app on every device", script: s };
  },
};

/** A fresh scene (`now` = when it is shown: epoch ms of its last event). */
export function teamScene(id: TeamSceneId, now = Date.now()): TeamScene {
  const probe = SCENES[id](0);
  const end = Math.max(0, ...probe.script.events.map((e) => e.at));
  const sc = SCENES[id](now - end);
  const events = sc.script.sorted();
  return { ...sc, events, end: Math.max(0, ...events.map((e) => e.at)) };
}
export const isTeamSceneId = (v: string | null | undefined): v is TeamSceneId => !!v && (TEAM_SCENE_IDS as readonly string[]).includes(v);

/* ---------------- folding a scene (render tests, the harness's static mode) ---------------- */

export interface Folded { swarm: SwarmState; turn: UiMessage | null }

/** The root turn as the chat page starts it (a live turn, chat.tsx's placeholder). */
export const rootTurn = (scene: TeamScene): UiMessage => ({ id: `a_${scene.id}`, role: "assistant", content: scene.answer ?? "", tools: [], status: scene.answer ? "done" : "streaming", startedAt: scene.script.o.base });
/** One event into the folded state, through the real reducers (what chat.tsx and SwarmStore do). */
export function foldEvent(f: Folded, scene: TeamScene, e: WireEvent): Folded {
  const now = scene.script.o.base + e.at;
  const r = routeOf(e);
  let { swarm, turn } = f;
  if (r.swarm) swarm = e.ch === "account" ? applyAccountEvent(swarm, scene.sid, e.type, e.data, now) : applySwarmEvent(swarm, e.type, e.data, now);
  if (r.turn && turn) turn = applyChatEvent(turn, toChatEvent({ event: e.type, data: JSON.stringify(e.data) }), now);
  return { swarm, turn };
}
/** Every event up to `t` (default: the whole scene). */
export function foldScene(scene: TeamScene, t = scene.end): Folded {
  let f: Folded = { swarm: emptySwarm(), turn: rootTurn(scene) };
  for (const e of scene.events) if (e.at <= t) f = foldEvent(f, scene, e);
  return f;
}

/* ---------------- a fake client.swarm (answers from the scene, records calls) ---------------- */

export interface RecordedCall { method: string; args: unknown[]; at: number }
export interface FakeSwarmHooks {
  /** The scene time the page is at (static: the scene end; play: the playhead). */
  now(): number;
  /** Events the fake emits in reply to an action (an approval settled, a helper stopped), in the order to apply. */
  emit(events: WireEvent[]): void;
  /** Folded state, to answer snapshots. */
  state(): SwarmState;
}

/** The parts of `HermesClient["swarm"]` the UI calls, plus the §14 additions wire.ts looks for. */
export function fakeSwarmApi(scene: TeamScene, hooks: FakeSwarmHooks, calls: RecordedCall[] = []) {
  const s = scene.script;
  const rec = (method: string, ...args: unknown[]) => { calls.push({ method, args, at: Date.now() }); };
  const ev = (type: string, data: Record<string, unknown>, ch: WireEvent["ch"] = "chat"): WireEvent => ({ at: hooks.now(), ch, type, data });
  const notFound = (code: string) => Object.assign(new Error(code), { status: 404, code });
  const memberEnv = (mid: string) => {
    const m = s.members.get(mid);
    return { swarm_run_id: s.o.runId, run_id: s.o.chatRunId, member_id: mid, subagent_id: mid, goal: m?.goal, node: m?.node ?? null, parent_id: m?.parent ?? null, depth: m?.depth, child_session_id: m?.session };
  };
  let leases = 0;
  const api = {
    calls,
    async runs(sessionId: string) { rec("runs", sessionId); return Object.values(hooks.state().runs).map((r) => snapshotOf(r, s, hooks.now()).run); },
    async run(runId: string): Promise<SwarmRunSnapshot> {
      rec("run", runId);
      const r = hooks.state().runs[runId];
      if (!r) throw notFound("not_found");
      return snapshotOf(r, s, hooks.now());
    },
    async snapshots(sessionId: string) { rec("snapshots", sessionId); return Object.values(hooks.state().runs).map((r) => snapshotOf(r, s, hooks.now())); },
    /** helper-live.ts: `transcript(run, member, {after})` (only rows after the cursor when given). */
    async transcript(runId: string, mid: string, opts?: { after?: string | null }) {
      rec("transcript", runId, mid, opts?.after ?? null);
      const t = transcriptAt(s, mid, hooks.now(), opts?.after ?? null);
      if (!t) throw notFound("not_found");
      return t;
    },
    async transcriptAfter(runId: string, mid: string, after?: string | null) {
      rec("transcriptAfter", runId, mid, after ?? null);
      const t = transcriptAt(s, mid, hooks.now(), after);
      if (!t) throw notFound("not_found");
      return t;
    },
    /** §14.3 one lease per screen: a watch without `watchId` starts one, with it renews it; unwatch ends only it. */
    async watch(runId: string, mid: string, watchId?: string | null) { rec("watch", runId, mid); return { ok: true, ttl_s: 20, watch_id: watchId || `w_${mid}_${++leases}` }; },
    async unwatch(runId: string, mid: string, _watchId?: string | null) { rec("unwatch", runId, mid); return { ok: true }; },
    /** helper-live.ts: watch now, renew while open (not needed for a fixture), unwatch on stop. */
    watchLoop(runId: string, mid: string) {
      rec("watch", runId, mid);
      let on = true;
      return () => { if (on) { on = false; rec("unwatch", runId, mid); } };
    },
    async asks() {
      rec("asks");
      const out: SwarmAsk[] = [];
      for (const r of Object.values(hooks.state().runs)) for (const a of r.approvals) out.push({ session_id: s.o.sid, request_id: a.request_id, kind: "approval", swarm_run_id: r.id, member_id: a.member_id, path: a.path ?? [], goal: a.goal, node: a.node ?? null, command: a.command, description: a.description, at: (a.at ?? 0) / 1000 });
      return { asks: out };
    },
    async stopRun(runId: string) {
      rec("stopRun", runId);
      const out: WireEvent[] = [];
      for (const m of Object.values(hooks.state().runs[runId]?.members ?? {})) if (["queued", "running", "waiting"].includes(m.status)) out.push(ev("subagent.complete", { ...memberEnv(m.id), status: "interrupted", summary: "Stopped by you." }));
      out.push(ev("swarm.run", { swarm_run_id: runId, run_id: s.o.chatRunId, title: s.o.title, status: "stopped", budget_usd: 0.5, spent_usd: 0, members_count: s.members.size }));
      hooks.emit(out);
      return { ok: true };
    },
    async stopMember(runId: string, mid: string) {
      rec("stopMember", runId, mid);
      const run = hooks.state().runs[runId];
      if (!run?.members[mid]) throw notFound("not_found");
      // The member and its whole subtree stop (instance semantics, §14.4).
      const ids = [mid];
      for (let i = 0; i < ids.length; i++) for (const m of Object.values(run.members)) if (m.parentId === ids[i] && !ids.includes(m.id)) ids.push(m.id);
      hooks.emit(ids.filter((id) => ["queued", "running", "waiting"].includes(run.members[id]!.status)).map((id) => ev("subagent.complete", { ...memberEnv(id), status: "interrupted", summary: "Stopped by you." })));
      return { ok: true, members: ids };
    },
    async steer(runId: string, mid: string, text: string) {
      rec("steer", runId, mid, text);
      const run = hooks.state().runs[runId];
      const m = run?.members[mid];
      if (!m) throw notFound("not_found");
      if (["done", "failed", "stopped", "interrupted"].includes(m.status)) throw Object.assign(new Error("finished"), { status: 409, code: "finished" });
      const id = 900 + calls.length;
      const message: SwarmWireMessage = { id, swarm_run_id: runId, from: "user", to: mid, kind: "steer", body: text, ref: null, created_at: (s.o.base + hooks.now()) / 1000, read_at: null };
      s.members.get(mid)?.rows.push({ role: "user", content: text, display_kind: "steer", timestamp: message.created_at as number, at: hooks.now() });
      hooks.emit([ev("swarm.message", { swarm_run_id: runId, run_id: s.o.chatRunId, message })]);
      return { ok: true, message, live: true, delivered: true };
    },
    async answer(runId: string, messageId: number, text: string) {
      rec("answer", runId, messageId, text);
      const q = hooks.state().runs[runId]?.messages.find((x) => x.id === messageId && x.kind === "question");
      if (!q) throw notFound("not_found");
      if (q.read_at) throw Object.assign(new Error("answered"), { status: 409, code: "answered" });
      const message: SwarmWireMessage = { id: 950 + calls.length, swarm_run_id: runId, from: "user", to: q.from_id, kind: "answer", body: text, ref: null, created_at: (s.o.base + hooks.now()) / 1000, reply_to: messageId };
      hooks.emit([
        ev("swarm.message", { swarm_run_id: runId, run_id: s.o.chatRunId, message }),
        ev("swarm.ask.done", { sessionId: s.o.sid, requestId: `q:${runId}:${messageId}`, outcome: "answered", via: "chat" }, "account"),
        ev("swarm.run", { swarm_run_id: runId, run_id: s.o.chatRunId, title: s.o.title, status: "running", budget_usd: 0.5, spent_usd: 0, members_count: s.members.size, member: { id: q.from_id, status: "running", waiting_on: null } }),
      ]);
      return { ok: true, message };
    },
    async approve(runId: string, requestId: string, choice: "once" | "session" | "deny") {
      rec("approve", runId, requestId, choice);
      const st = hooks.state();
      const a = Object.values(st.runs).flatMap((r) => r.approvals).find((x) => x.request_id === requestId);
      if (!a) throw notFound("not_pending");
      hooks.emit(settleEvents(s, a.member_id, requestId, choice, "swarm", hooks.now()));
      return { ok: true, resolved: 1 };
    },
    async resume(runId: string) { rec("resume", runId); return { ok: true, started: true, chat_run_id: "chatrun_resumed" }; },
    async setBudget(runId: string, usd: number) { rec("setBudget", runId, usd); return { ok: true }; },
    async send(runId: string, to: string, text: string) { rec("send", runId, to, text); return { ok: true }; },
    async watchSession(sid: string) { rec("watchSession", sid); return { ok: true }; },
    async unwatchSession(sid: string) { rec("unwatchSession", sid); return { ok: true }; },
    async load(sessionId: string) { rec("load", sessionId); return hooks.state(); },
  };
  return api;
}

/** What settling an ask looks like on the wire: the resolution on the root stream + account event, then the helper goes on. */
export function settleEvents(s: SceneScript, mid: string, requestId: string, choice: "once" | "session" | "deny", via: string, at: number): WireEvent[] {
  const m = s.members.get(mid);
  const env = { swarm_run_id: s.o.runId, run_id: s.o.chatRunId, member_id: mid, subagent_id: mid, goal: m?.goal, node: m?.node ?? null, parent_id: m?.parent ?? null, depth: m?.depth, child_session_id: m?.session };
  const allowed = choice !== "deny";
  return [
    { at, ch: "chat", type: "approval.responded", data: { run_id: s.o.chatRunId, request_id: requestId, choice, via, swarm: { run_id: s.o.runId, member_id: mid } } },
    { at, ch: "account", type: "swarm.ask.done", data: { sessionId: s.o.sid, requestId, outcome: allowed ? "allowed" : "denied", choice, via } },
    { at, ch: "chat", type: "swarm.run", data: { swarm_run_id: s.o.runId, run_id: s.o.chatRunId, title: s.o.title, status: "running", budget_usd: 0.5, spent_usd: 0, members_count: s.members.size, member: { id: mid, status: "running", waiting_on: null } } },
    allowed
      ? { at, ch: "chat", type: "subagent.tool", data: { ...env, tool_name: "terminal", args: { command: "rm -rf ./build" }, preview: "rm -rf ./build", tool_call_id: `call_settle_${requestId}` } }
      : { at, ch: "chat", type: "subagent.complete", data: { ...env, status: "completed", summary: "You said no, so I did not run it." } },
  ];
}
