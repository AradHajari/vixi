// Mock of the personal always-on agents (docs/AGENTS.md §3): every /v1/user-agents* route and GET /v1/needs-you, per user,
// in memory, seeded from MOCK_AGENTS (Scout: idle with a history of every wake kind and status; Ledger: needs you;
// Atlas: paused). Agents live: a wake is queued, runs for MOCK_AGENT_RUN_MS (default 5 s) and ends `ok` with a summary;
// Pause and Stop cancel the live run. Every change pushes `agent.changed {id}`, every run step `automation.run {id,
// runId, agentId, status, name, …}`, the way time.ts pushes its events.
// Routines are automations in the time mock's store (seeded here when its fixtures have none with an agent); their runs
// are that store's runs. Creating an automation with `agentId` and stopping a carrier's run are answered here, before time.ts.
// Test hooks (control port): POST /__mock/agents/reset {email, empty?}, /__mock/agents/cap {email, id?, on?},
// /__mock/agents/wake {email, id?, kind?, title?, ms?, end?, summary?}.
import type http from "node:http";
import { randomUUID } from "node:crypto";
import type {
  AgentActivityDto, AgentWakeKind, AutomationDto, AutomationRunDto, AutomationRunStatus, NeedsYouDto, TodoDto, Trigger, UserAgentDto,
} from "../../protocol/src/index.ts";
import { AGENT_DEFAULTS, AGENT_LIMITS, AgentWakeBody, UserAgentInput, UserAgentPatch, defaultCatchUp, describeTrigger, isLiveRun } from "../../protocol/src/index.ts";
import { nextTriggerRuns } from "../../client/src/time.ts";
import { MOCK_AGENTS } from "./agents-fixture.ts";

/** What this mock reads and writes in the time mock's per-user store (time.ts `store(uid)`). */
interface TimeStore { automations: Map<string, AutomationDto>; runs: AutomationRunDto[]; todos: Map<string, TodoDto> }
interface Deps {
  json: (res: http.ServerResponse, status: number, body?: unknown) => void;
  err: (res: http.ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>) => void;
  push: (userId: string, frame: { ch: string; kind: string; body?: unknown }) => void;
  body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  timeStore: (userId: string) => TimeStore;
  /** True on a paid plan (AGENT_LIMITS.paid), else the free limits apply. */
  paid: (userId: string) => boolean;
}

type Live = "status" | "liveRun" | "needsYou" | "nextWakeAt" | "lastActiveAt" | "lastSummary" | "openTasks" | "routines" | "runsToday" | "costTodayCents" | "capReached";
interface Rec {
  a: Omit<UserAgentDto, Live>;
  /** Routines Pause put on hold (Resume turns exactly these back on). */
  held: string[];
  /** Runs counted for today that have no row here (the seed's morning, the cap hook), and open tasks until real ones exist. */
  baseRuns: number; baseTasks: number;
}
type Row = AgentActivityDto & { agentId: string };
interface UserAgents { agents: Map<string, Rec>; rows: Row[]; timers: Set<ReturnType<typeof setTimeout>>; since: number }

const MIN = 60_000, HOUR = 60 * MIN;
const rid = (p: string) => `${p}_${randomUUID().slice(0, 8)}`;
const iso = (d: Date | number) => new Date(d).toISOString();
const RUN_MS = () => Number(process.env.MOCK_AGENT_RUN_MS ?? 5000);
const carrierId = (agentId: string) => `carrier_${agentId}`;
const when = (r: Pick<AutomationRunDto, "firedAt" | "scheduledFor">) => r.firedAt ?? r.scheduledFor ?? "";
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** The next check-in: the contract's daytime slots (every 30 min / hour 7-22, every 4 h at 8/12/16/20, daily at 9), on a stable minute per agent. */
export function nextCheckin(checkinMin: number | null, agentId: string, now = new Date()): Date | null {
  if (!checkinMin) return null;
  const m = [...agentId].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 60, 7);
  const hours = checkinMin === 240 ? [8, 12, 16, 20] : checkinMin === 1440 ? [9] : Array.from({ length: 16 }, (_, i) => 7 + i);
  const mins = checkinMin === 30 ? [m % 30, (m % 30) + 30] : [m];
  for (let day = 0; day < 2; day++) for (const h of hours) for (const mi of mins) {
    const d = new Date(now); d.setDate(d.getDate() + day); d.setHours(h, mi, 0, 0);
    if (+d > +now) return d;
  }
  return null;
}

const DONE: Record<AgentWakeKind, string[]> = {
  checkin: ["Checked your inbox and calendar. Nothing needs you.", "2 new emails, both newsletters. Archived them.", "Your 3 pm moved to 3:30. I updated the prep notes."],
  manual: ["Looked around: nothing new since the last check-in.", "One thing: the Northwind invoice is still unpaid. I added a task."],
  message: ["Done. The details are in the chat.", "Got it. I wrote it down in my notes and will keep an eye on it."],
  task: ["Done. I left the result in the chat.", "Finished. Two options are ready for you to pick from."],
  routine: ["Done. 2 things need you, the rest is handled."],
};

function seed(uid: string, d: Deps, empty: boolean): UserAgents {
  const now = Date.now();
  const u: UserAgents = { agents: new Map(), rows: [], timers: new Set(), since: now };
  if (empty) return u;
  const agent = (x: { id: string; name: string; emoji: string; role: string }, extra: Partial<Rec["a"]>, base: { runs: number; tasks: number }) => {
    const rec: Rec = {
      a: {
        ...x, color: null, instructions: "", state: "active", mode: AGENT_DEFAULTS.mode, checkinMin: AGENT_DEFAULTS.checkinMin, dailyRuns: AGENT_DEFAULTS.dailyRuns, dailyBudgetCents: null,
        node: null, deliver: "app", memory: "", memoryUpdatedAt: null, memoryBy: null, createdBy: "user", createdAt: iso(now - 21 * 24 * HOUR), updatedAt: iso(now - 2 * HOUR), ...extra,
      },
      held: [], baseRuns: base.runs, baseTasks: base.tasks,
    };
    u.agents.set(rec.a.id, rec);
    return rec;
  };
  const row = (agentId: string, kind: AgentWakeKind, title: string, status: AutomationRunStatus, agoMin: number, extra: Partial<Row> = {}) => {
    const at = now - agoMin * MIN;
    const ran = status !== "skipped" && status !== "missed";
    const r: Row = {
      id: rid("run"), automationId: carrierId(agentId), agentId, kind, title, routineId: null, todoId: null, scheduledFor: iso(at), firedAt: ran ? iso(at + 1500) : null,
      finishedAt: iso(at + (ran ? 40_000 + (agoMin % 7) * 9000 : 0)), status, reason: { source: kind }, sessionId: ran ? `sess_${agentId}_${u.rows.length}` : null, swarmRunId: null,
      summary: null, error: null, costCents: status === "ok" || status === "needs_input" ? 2 + (agoMin % 5) : status === "silent" ? 1 : null, ...extra,
    };
    u.rows.push(r);
    return r;
  };

  const S = MOCK_AGENTS.scout.id, L = MOCK_AGENTS.ledger.id, A = MOCK_AGENTS.atlas.id;
  agent(MOCK_AGENTS.scout, {
    instructions: "Watch my inbox during the day. Flag anything from a customer or my accountant, draft short replies to simple questions, and archive newsletters. Never send anything without asking.",
    checkinMin: 60, mode: "smart", memoryBy: "agent", memoryUpdatedAt: iso(now - 95 * MIN),
    memory: [
      "2026-11-24: Kim at Northwind prefers short replies, no greeting line.",
      "2026-11-27: Newsletters from Stratechery and Lenny stay in the inbox, the rest get archived.",
      "2026-11-30: The accountant (Dana) sends invoices on the last Friday. Flag them the same day.",
      "2026-12-01: Arad answers customer emails himself before 10 am. Do not draft those in the morning.",
      "2026-12-02: Waiting for Maya's answer about the Q1 offsite dates.",
    ].join("\n"),
  }, { runs: 7, tasks: 3 });
  row(S, "checkin", "Check-in", "ok", 25, { summary: "2 emails need replies: Kim (Northwind) asks for the invoice, Maya moved the design review. Drafts are ready." });
  row(S, "message", "Keep an eye out for the Lisbon hotel confirmation", "ok", 95, { summary: "Got it. I wrote it down in my notes and will flag the confirmation when it lands." });
  row(S, "checkin", "Check-in", "silent", 145, { summary: "Nothing new." });
  row(S, "task", "Reply to the landlord about the lease", "ok", 210, { summary: "Drafted the reply and saved it in Drafts. It asks for the renewal terms in writing.", todoId: "todo_scout_lease" });
  row(S, "manual", "Check-in", "ok", 330, { summary: "Looked around: one unread email from Dana with the November invoice. Flagged it." });
  row(S, "task", "Unsubscribe from the airline promo emails", "cancelled", 26 * 60, { summary: null });
  row(S, "checkin", "Check-in", "failed", 27 * 60, { error: "Gmail timed out. I will try again at the next check-in." });
  row(S, "checkin", "Check-in", "skipped", 30 * 60, { summary: "Daily limit reached." });
  row(S, "checkin", "Check-in", "missed", 50 * 60, { summary: "Your computer was asleep." });

  agent(MOCK_AGENTS.ledger, {
    instructions: "Keep track of my bills and subscriptions. Tell me a week before anything renews, and look for ones I no longer use.",
    checkinMin: 240, mode: "manual", memoryBy: "user", memoryUpdatedAt: iso(now - 3 * 24 * HOUR),
    memory: "Rent is due on the 1st.\nFigma: 3 seats, only 2 in use.\nNever cancel anything without asking me first.",
  }, { runs: 3, tasks: 2 });
  row(L, "task", "Cancel the unused Figma seat", "needs_input", 40, { summary: "Figma charges $15 to remove a seat mid-cycle. Cancel now, or wait until it renews on the 14th?", todoId: "todo_ledger_figma" });
  row(L, "checkin", "Check-in", "ok", 4 * 60 + 10, { summary: "Electricity bill ($84.20) is due Friday. I added a task." });
  row(L, "checkin", "Check-in", "silent", 8 * 60 + 10, { summary: "Nothing new." });

  agent(MOCK_AGENTS.atlas, {
    instructions: "Plan my trips: compare flights and hotels, hold the best options and ask me before booking anything.",
    state: "paused", checkinMin: 1440, mode: "auto", dailyRuns: 12, memoryBy: "agent", memoryUpdatedAt: iso(now - 6 * 24 * HOUR),
    memory: "2026-11-20: Prefers aisle seats and morning departures.\n2026-11-26: Lisbon, Dec 5 to 8. Flight TP 258 is booked.",
  }, { runs: 0, tasks: 1 });
  row(A, "checkin", "Check-in", "ok", 6 * 24 * 60, { summary: "Lisbon: 3 hotels under $180 near Baixa are on hold until Friday." });
  row(A, "message", "Find a dinner place for Saturday in Lisbon", "ok", 6 * 24 * 60 + 200, { summary: "Three options with a table at 8 pm. Details are in the chat." });

  // Routines: automations with `agentId` in the time mock's store. Seeded only when its own fixtures have none.
  const store = d.timeStore(uid);
  if (![...store.automations.values()].some((x) => x.agentId)) {
    const routine = (agentId: string, name: string, icon: string, trigger: Trigger, prompt: string, extra: Partial<AutomationDto> = {}) => {
      const next = nextTriggerRuns(trigger, new Date(now), 1)[0];
      const a: AutomationDto = {
        id: rid("auto"), name, icon, kind: "agent", trigger, action: { prompt, deliver: "app", silentOk: true }, state: "active", triggerText: describeTrigger(trigger), showOnCalendar: false, color: null,
        nextRunAt: next ? iso(next) : null, lastRunAt: null, lastStatus: null, lastSummary: null, runCount: 0, maxRuns: null, endsAt: null, cooldownMin: 0, dailyCap: null,
        catchUp: defaultCatchUp(trigger.type), createdBy: "user", sourceSessionId: null, memberId: null, agentId, createdAt: iso(now - 14 * 24 * HOUR), updatedAt: iso(now), ...extra,
      };
      if (a.state !== "active") a.nextRunAt = null;
      store.automations.set(a.id, a);
      return a;
    };
    const ran = (a: AutomationDto, status: AutomationRunStatus, agoMin: number, text: string | null) => {
      const at = now - agoMin * MIN;
      const r: AutomationRunDto = {
        id: rid("run"), automationId: a.id, scheduledFor: iso(at), firedAt: iso(at + 2000), finishedAt: iso(at + 52_000), status, reason: null, sessionId: `sess_${a.id}_${agoMin}`, swarmRunId: null,
        summary: status === "failed" ? null : text, error: status === "failed" ? text : null, costCents: status === "ok" ? 4 : 1,
      };
      store.runs.push(r);
      a.runCount += 1;
      if (!a.lastRunAt || r.finishedAt! > a.lastRunAt) Object.assign(a, { lastRunAt: r.finishedAt, lastStatus: status, lastSummary: r.summary });
    };
    const sweep = routine(S, "Morning inbox sweep", "inbox", { type: "cron", cron: "0 8 * * 1-5" }, "Go through everything that arrived overnight and tell me what needs me first.");
    ran(sweep, "ok", 7 * 60, "14 new emails overnight. 3 need you: Kim, Dana and the landlord.");
    ran(sweep, "ok", 31 * 60, "9 new emails. 1 needs you: the offsite venue wants a deposit.");
    ran(sweep, "failed", 55 * 60, "Gmail timed out.");
    routine(S, "When an invoice arrives", "receipt", { type: "email", provider: "google", subjectContains: "invoice" }, "Read the invoice, tell me the amount and the due date, and add a task to pay it.");
    const subs = routine(L, "Subscriptions review", "card", { type: "cron", cron: "0 9 1 * *" }, "List every subscription that renewed last month and what it cost. Point out the ones I did not use.");
    ran(subs, "ok", 26 * 60, "11 subscriptions, $214 in total. You did not open Calm or Figma this month.");
    const fares = routine(A, "Flight price watch", "plane", { type: "cron", cron: "0 7 * * *" }, "Check the fare for my saved trips and tell me when one drops by 10% or more.", { state: "paused" });
    u.agents.get(A)!.held.push(fares.id);
    store.runs.sort((x, y) => when(y).localeCompare(when(x)));
  }
  u.rows.sort((x, y) => when(y).localeCompare(when(x)));
  return u;
}

export function createUserAgentsMock(d: Deps) {
  const users = new Map<string, UserAgents>();
  const of = (uid: string) => { let u = users.get(uid); if (!u) users.set(uid, (u = seed(uid, d, false))); return u; };
  const later = (u: UserAgents, ms: number, fn: () => void) => { const t = setTimeout(() => { u.timers.delete(t); fn(); }, ms); u.timers.add(t); };
  const drop = (u: UserAgents) => { for (const t of u.timers) clearTimeout(t); u.timers.clear(); };

  const routinesOf = (uid: string, agentId: string) => [...d.timeStore(uid).automations.values()].filter((a) => a.agentId === agentId);
  /** Its wake-ups, newest first: this mock's carrier runs plus the time store's runs of its routines. */
  const activity = (uid: string, agentId: string): AgentActivityDto[] => {
    const routines = new Map(routinesOf(uid, agentId).map((a) => [a.id, a]));
    const own = of(uid).rows.filter((r) => r.agentId === agentId).map(({ agentId: _a, ...r }) => r);
    const theirs = d.timeStore(uid).runs.filter((r) => routines.has(r.automationId))
      .map((r): AgentActivityDto => ({ ...r, kind: "routine", title: routines.get(r.automationId)!.name, routineId: r.automationId, todoId: null }));
    return [...own, ...theirs].sort((x, y) => when(y).localeCompare(when(x)));
  };
  const today = () => { const t = new Date(); t.setHours(0, 0, 0, 0); return +t; };

  function dto(uid: string, rec: Rec): UserAgentDto {
    const u = of(uid);
    const a = rec.a;
    const rows = activity(uid, a.id);
    const routines = routinesOf(uid, a.id);
    const live = rows.find((r) => isLiveRun(r.status)) ?? null;
    const asks = rows.find((r) => r.status === "needs_input") ?? null;
    const last = rows.find((r) => !isLiveRun(r.status) && r.status !== "skipped" && r.status !== "missed") ?? null;
    const fresh = rows.filter((r) => r.firedAt && Date.parse(r.firedAt) >= Math.max(u.since, today()));
    const runsToday = rec.baseRuns + fresh.length;
    const costTodayCents = rec.baseRuns * 3 + fresh.reduce((n, r) => n + (r.costCents ?? 0), 0);
    const paused = a.state === "paused";
    const next = paused ? [] : [nextCheckin(a.checkinMin, a.id), ...routines.filter((x) => x.state === "active" && x.nextRunAt).map((x) => new Date(x.nextRunAt!))].filter((x): x is Date => !!x).sort((x, y) => +x - +y);
    const todos = [...d.timeStore(uid).todos.values()];
    return {
      ...a,
      status: paused ? "paused" : asks ? "needs_you" : live ? "working" : "idle",
      liveRun: live ? { runId: live.id, automationId: live.automationId, sessionId: live.sessionId, kind: live.kind, title: live.title, startedAt: live.firedAt ?? live.scheduledFor ?? iso(Date.now()) } : null,
      needsYou: asks ? { runId: asks.id, automationId: asks.automationId, sessionId: asks.sessionId, question: asks.summary ?? "", at: asks.finishedAt ?? when(asks) } : null,
      nextWakeAt: next[0] ? iso(next[0]) : null,
      lastActiveAt: last ? last.finishedAt ?? when(last) : null, lastSummary: last ? last.error ?? last.summary : null,
      // Real tasks once the todo fixtures carry agents (lane T's time.ts); a fixed number until then.
      openTasks: todos.some((t) => t.agentId) ? todos.filter((t) => t.agentId === a.id && !t.doneAt).length : rec.baseTasks,
      routines: routines.length, runsToday, costTodayCents,
      capReached: runsToday >= a.dailyRuns || (a.dailyBudgetCents != null && costTodayCents >= a.dailyBudgetCents),
    };
  }

  const changed = (uid: string, id: string, deleted = false) => d.push(uid, { ch: "events", kind: "agent.changed", body: { id, ...(deleted ? { deleted } : {}) } });
  const autoChanged = (uid: string, id: string, deleted = false) => d.push(uid, { ch: "events", kind: "automation.changed", body: { id, ...(deleted ? { deleted } : {}) } });
  /** One step of a run: the `automation.run` frame (with `agentId`) and the agent's new live summary. */
  const emit = (uid: string, name: string, r: Pick<Row, "id" | "automationId" | "status" | "summary" | "sessionId">, agentId: string) => {
    d.push(uid, { ch: "events", kind: "automation.run", body: { id: r.automationId, runId: r.id, status: r.status, summary: r.summary, sessionId: r.sessionId, name, agentId } });
    changed(uid, agentId);
  };

  /** Wake it: queued now, running after a beat, then `end` (ok by default) after `ms`. */
  function startRun(uid: string, rec: Rec, kind: AgentWakeKind, title: string, o: { ms?: number; end?: AutomationRunStatus; summary?: string; todoId?: string | null; message?: string } = {}): Row {
    const u = of(uid);
    const id = rec.a.id;
    const row: Row = {
      id: rid("run"), automationId: carrierId(id), agentId: id, kind, title: clip(title.replace(/\s+/g, " ").trim(), 80) || "Check-in", routineId: null, todoId: o.todoId ?? null,
      scheduledFor: iso(Date.now()), firedAt: null, finishedAt: null, status: "queued", reason: { source: kind, ...(o.todoId ? { todoId: o.todoId } : {}), ...(kind === "manual" ? { manual: true } : {}) },
      sessionId: null, swarmRunId: null, summary: null, error: null, costCents: null,
    };
    u.rows.unshift(row);
    emit(uid, rec.a.name, row, id);
    later(u, 500, () => {
      if (row.status !== "queued") return;
      Object.assign(row, { status: "running", firedAt: iso(Date.now()), sessionId: `sess_${id}_${row.id}` });
      emit(uid, rec.a.name, row, id);
    });
    later(u, Math.max(800, o.ms ?? RUN_MS()), () => {
      if (row.status !== "running") return;
      const end = o.end ?? "ok";
      const pool = DONE[kind];
      const text = o.summary ?? (end === "ok" ? pool[u.rows.length % pool.length]! : end === "silent" ? "Nothing new." : end === "needs_input" ? "I need your answer before I go on." : null);
      Object.assign(row, { status: end, finishedAt: iso(Date.now()), summary: end === "failed" ? null : text, error: end === "failed" ? o.summary ?? "It did not finish. I will try again." : null, costCents: end === "silent" ? 1 : 3 });
      if (kind === "message" && end === "ok") {
        const day = iso(Date.now()).slice(0, 10);
        Object.assign(rec.a, { memory: `${rec.a.memory}${rec.a.memory ? "\n" : ""}${day}: ${clip(o.message ?? title, 160)}`.slice(-20_000), memoryBy: "agent", memoryUpdatedAt: iso(Date.now()) });
      }
      emit(uid, rec.a.name, row, id);
    });
    return row;
  }
  /** Cancels what is live for the agent: its carrier rows here and its routines' runs in the time store. */
  function stopLive(uid: string, rec: Rec, only?: string): number {
    const u = of(uid);
    let n = 0;
    for (const r of u.rows) {
      if (r.agentId !== rec.a.id || !isLiveRun(r.status) || (only && r.id !== only)) continue;
      Object.assign(r, { status: "cancelled", finishedAt: iso(Date.now()) });
      emit(uid, rec.a.name, r, rec.a.id);
      n++;
    }
    if (only) return n;
    const mine = new Set(routinesOf(uid, rec.a.id).map((a) => a.id));
    for (const r of d.timeStore(uid).runs) {
      if (!mine.has(r.automationId) || !isLiveRun(r.status)) continue;
      Object.assign(r, { status: "cancelled", finishedAt: iso(Date.now()) });
      emit(uid, rec.a.name, r, rec.a.id);
      n++;
    }
    return n;
  }

  function limitsOk(res: http.ServerResponse, uid: string, v: { checkinMin?: number | null; dailyRuns?: number }): boolean {
    const lim = d.paid(uid) ? AGENT_LIMITS.paid : AGENT_LIMITS.free;
    if (v.checkinMin != null && v.checkinMin < lim.checkinMin) { d.err(res, 403, "upgrade_required", "Checking in more often than every 4 hours is part of Vixi AI Pro.", { limit: "checkinMin", min: lim.checkinMin }); return false; }
    if (v.dailyRuns != null && v.dailyRuns > lim.dailyRunsMax) { d.err(res, 403, "upgrade_required", `Your plan allows up to ${lim.dailyRunsMax} runs a day for each agent.`, { limit: "dailyRuns", max: lim.dailyRunsMax }); return false; }
    return true;
  }

  return {
    reset: () => { for (const u of users.values()) drop(u); users.clear(); },
    hooks: {
      /** A fresh seed, or no agents at all (`empty`). */
      reset: (uid: string, empty = false) => { const old = users.get(uid); if (old) drop(old); users.set(uid, seed(uid, d, empty)); changed(uid, "*"); },
      /** Uses up (or frees) an agent's daily limit. */
      cap: (uid: string, id: string | undefined, on: boolean) => {
        const u = of(uid); const rec = u.agents.get(id ?? MOCK_AGENTS.scout.id);
        if (!rec) return null;
        rec.baseRuns = on ? rec.a.dailyRuns : 7;
        changed(uid, rec.a.id);
        return dto(uid, rec);
      },
      /** Starts a wake of any kind that ends as asked (a long `ms` keeps it live for a screenshot). */
      wake: (uid: string, id: string | undefined, o: { kind?: AgentWakeKind; title?: string; ms?: number; end?: AutomationRunStatus; summary?: string }) => {
        const rec = of(uid).agents.get(id ?? MOCK_AGENTS.scout.id);
        return rec ? startRun(uid, rec, o.kind ?? "checkin", o.title ?? "Check-in", o) : null;
      },
    },
    /** For the todo mock (time.ts): a task was handed to this agent, so it wakes for it. Null when there is no such agent or it is paused. */
    startTask: (uid: string, agentId: string, todo: { id: string; title: string }) => {
      const rec = of(uid).agents.get(agentId);
      return rec && rec.a.state === "active" ? startRun(uid, rec, "task", todo.title, { todoId: todo.id }) : null;
    },
    /** True when handled: /v1/user-agents*, /v1/needs-you, and the two automation routes that involve an agent. */
    async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string): Promise<boolean> {
      const p = url.pathname, m = req.method ?? "GET";
      let mm: RegExpExecArray | null;
      const json = (s: number, v?: unknown) => { d.json(res, s, v); return true; };

      // Stop one wake-up of a carrier (the automations route the Activity list calls). Routines' runs are time.ts's.
      if (m === "POST" && (mm = /^\/v1\/automations\/(carrier_[^/]+)\/runs\/([^/]+)\/cancel$/.exec(p))) {
        const u = of(uid);
        const row = u.rows.find((r) => r.automationId === decodeURIComponent(mm![1]!) && r.id === decodeURIComponent(mm![2]!));
        const rec = row && u.agents.get(row.agentId);
        if (!row || !rec) { d.err(res, 404, "not_found", "No such run."); return true; }
        stopLive(uid, rec, row.id);
        const { agentId: _a, ...out } = row;
        return json(200, out);
      }
      // A new routine: an automation created with `agentId` (time.ts creates the plain ones).
      if (m === "POST" && p === "/v1/automations") {
        const b = await d.body(req).catch(() => ({} as Record<string, unknown>));
        if (typeof b.agentId !== "string" || !b.name || !b.trigger || !b.kind) return false;
        const rec = of(uid).agents.get(b.agentId);
        if (!rec) { d.err(res, 404, "not_found", "That agent is gone."); return true; }
        const trigger = b.trigger as Trigger;
        const next = nextTriggerRuns(trigger, new Date(), 1)[0];
        const a: AutomationDto = {
          id: rid("auto"), name: String(b.name), icon: (b.icon as string) ?? null, kind: b.kind as AutomationDto["kind"], trigger, action: (b.action as AutomationDto["action"]) ?? { deliver: "app", silentOk: true },
          state: b.paused || rec.a.state === "paused" ? "paused" : "active", triggerText: describeTrigger(trigger), showOnCalendar: !!b.showOnCalendar, color: (b.color as string) ?? null,
          nextRunAt: next ? iso(next) : null, lastRunAt: null, lastStatus: null, lastSummary: null, runCount: 0, maxRuns: (b.maxRuns as number) ?? null, endsAt: (b.endsAt as string) ?? null,
          cooldownMin: (b.cooldownMin as number) ?? 0, dailyCap: (b.dailyCap as number) ?? null, catchUp: typeof b.catchUp === "boolean" ? b.catchUp : defaultCatchUp(trigger.type),
          createdBy: "user", sourceSessionId: null, memberId: null, agentId: rec.a.id, createdAt: iso(Date.now()), updatedAt: iso(Date.now()),
        };
        if (a.state !== "active") { a.nextRunAt = null; if (!b.paused) rec.held.push(a.id); }
        d.timeStore(uid).automations.set(a.id, a);
        autoChanged(uid, a.id);
        changed(uid, rec.a.id);
        return json(201, a);
      }

      if (m === "GET" && p === "/v1/needs-you") {
        const u = of(uid);
        const items: NeedsYouDto[] = [];
        for (const rec of u.agents.values()) {
          const x = dto(uid, rec);
          if (!x.needsYou || x.state === "paused") continue;
          const row = u.rows.find((r) => r.id === x.needsYou!.runId);
          items.push({ runId: x.needsYou.runId, automationId: x.needsYou.automationId, agentId: x.id, name: x.name, emoji: x.emoji, question: x.needsYou.question, sessionId: x.needsYou.sessionId, todoId: row?.todoId ?? null, at: x.needsYou.at });
        }
        // Plain automations whose latest run is waiting for the person.
        const store = d.timeStore(uid);
        for (const a of store.automations.values()) {
          if (a.agentId || a.lastStatus !== "needs_input") continue;
          const r = store.runs.find((x) => x.automationId === a.id && x.status === "needs_input");
          if (r) items.push({ runId: r.id, automationId: a.id, agentId: null, name: a.name, emoji: null, question: r.summary ?? "", sessionId: r.sessionId, todoId: null, at: r.finishedAt ?? when(r) });
        }
        return json(200, { items: items.sort((x, y) => y.at.localeCompare(x.at)) });
      }

      if (!/^\/v1\/user-agents(\/|$)/.test(p)) return false;
      const u = of(uid);
      const b = m === "GET" || m === "DELETE" ? {} : await d.body(req).catch(() => ({} as Record<string, unknown>));

      if (m === "GET" && p === "/v1/user-agents") return json(200, { agents: [...u.agents.values()].map((r) => dto(uid, r)) });
      if (m === "POST" && p === "/v1/user-agents") {
        const v = UserAgentInput.safeParse(b);
        if (!v.success) { d.err(res, 400, "invalid", v.error.issues[0]?.message ?? "Invalid agent."); return true; }
        const lim = d.paid(uid) ? AGENT_LIMITS.paid : AGENT_LIMITS.free;
        if (u.agents.size >= lim.agents) {
          d.err(res, 403, "upgrade_required", d.paid(uid) ? `Your plan includes ${lim.agents} agents. Delete one to add another.` : "Free includes 1 agent. Vixi AI Pro includes 10.", { limit: "agents", max: lim.agents });
          return true;
        }
        if (!limitsOk(res, uid, v.data)) return true;
        const ts = iso(Date.now());
        const { paused, ...x } = v.data;
        const rec: Rec = {
          a: {
            id: rid("agent"), name: x.name, emoji: x.emoji ?? AGENT_DEFAULTS.emoji, color: x.color ?? null, role: x.role ?? "", instructions: x.instructions ?? "", state: paused ? "paused" : "active",
            mode: x.mode ?? AGENT_DEFAULTS.mode, checkinMin: x.checkinMin === undefined ? AGENT_DEFAULTS.checkinMin : x.checkinMin, dailyRuns: x.dailyRuns ?? Math.min(AGENT_DEFAULTS.dailyRuns, lim.dailyRunsMax),
            dailyBudgetCents: x.dailyBudgetCents ?? null, node: x.node ?? null, deliver: x.deliver ?? "app", memory: x.memory ?? "", memoryUpdatedAt: x.memory ? ts : null, memoryBy: x.memory ? "user" : null,
            createdBy: "user", createdAt: ts, updatedAt: ts,
          },
          held: [], baseRuns: 0, baseTasks: 0,
        };
        u.agents.set(rec.a.id, rec);
        changed(uid, rec.a.id);
        return json(201, dto(uid, rec));
      }

      if (!(mm = /^\/v1\/user-agents\/([^/]+)(?:\/(pause|resume|run|stop|activity))?$/.exec(p))) return false;
      const rec = u.agents.get(decodeURIComponent(mm[1]!));
      const verb = mm[2];
      if (!rec) { d.err(res, 404, "not_found", "That agent is gone."); return true; }
      const a = rec.a;
      if (m === "GET" && !verb) return json(200, dto(uid, rec));
      if (m === "GET" && verb === "activity") return json(200, { activity: activity(uid, a.id).slice(0, Math.max(1, Math.min(200, Number(url.searchParams.get("limit") ?? 50)))) });
      if (m === "PATCH" && !verb) {
        const v = UserAgentPatch.safeParse(b);
        if (!v.success) { d.err(res, 400, "invalid", v.error.issues[0]?.message ?? "Invalid change."); return true; }
        if (!limitsOk(res, uid, v.data)) return true;
        const ts = iso(Date.now());
        Object.assign(a, v.data, { updatedAt: ts }, v.data.memory !== undefined ? { memoryBy: "user", memoryUpdatedAt: ts } : {});
        changed(uid, a.id);
        return json(200, dto(uid, rec));
      }
      if (m === "DELETE" && !verb) {
        stopLive(uid, rec);
        const store = d.timeStore(uid);
        for (const r of routinesOf(uid, a.id)) { store.automations.delete(r.id); autoChanged(uid, r.id, true); }
        const back: string[] = [];
        for (const t of store.todos.values()) if (t.agentId === a.id && !t.doneAt) { Object.assign(t, { agentId: null, assignee: "me", sessionId: null, runStatus: null, runSummary: null }); back.push(t.id); }
        if (back.length) d.push(uid, { ch: "events", kind: "todo.changed", body: { ids: back, actor: "user" } });
        u.agents.delete(a.id);
        u.rows = u.rows.filter((r) => r.agentId !== a.id);
        changed(uid, a.id, true);
        return json(200, { ok: true });
      }
      if (m !== "POST") return false;
      if (verb === "pause") {
        if (a.state !== "paused") {
          stopLive(uid, rec);
          a.state = "paused"; a.updatedAt = iso(Date.now());
          for (const r of routinesOf(uid, a.id)) if (r.state === "active") { r.state = "paused"; r.nextRunAt = null; rec.held.push(r.id); autoChanged(uid, r.id); }
          changed(uid, a.id);
        }
        return json(200, dto(uid, rec));
      }
      if (verb === "resume") {
        if (a.state !== "active") {
          a.state = "active"; a.updatedAt = iso(Date.now());
          for (const r of routinesOf(uid, a.id)) if (rec.held.includes(r.id)) { r.state = "active"; const n = nextTriggerRuns(r.trigger, new Date(), 1)[0]; r.nextRunAt = n ? iso(n) : null; autoChanged(uid, r.id); }
          rec.held = [];
          changed(uid, a.id);
        }
        return json(200, dto(uid, rec));
      }
      if (verb === "run") {
        const v = AgentWakeBody.safeParse(b);
        if (!v.success) { d.err(res, 400, "invalid", "Say what it should do."); return true; }
        if (a.state === "paused") { d.err(res, 409, "agent_paused", `${a.name} is paused. Resume it first.`); return true; }
        const msg = v.data.message;
        const { agentId: _a, ...row } = startRun(uid, rec, msg ? "message" : "manual", msg ?? "Check-in", { message: msg });
        return json(202, row);
      }
      if (verb === "stop") return json(200, { cancelled: stopLive(uid, rec) });
      return false;
    },
  };
}

/** A chat that shows the agent cards (chat/time/agent-card.tsx): the roster, then one agent. Used by scenarios.ts. */
export function agentsChatSegs() {
  const brief = (x: { id: string; name: string; emoji: string; role: string }, status: string) => ({ ...x, status });
  return [
    { text: "Here are your agents.\n\n" },
    { tool: "agent_manage", args: { action: "list" }, ms: 500,
      result: { agents: [brief(MOCK_AGENTS.scout, "idle"), brief(MOCK_AGENTS.ledger, "needs_you"), brief(MOCK_AGENTS.atlas, "paused")], card: { kind: "agents" } } },
    { tool: "agent_manage", args: { action: "update", agent: "Scout", checkin_min: 60 }, ms: 600,
      result: { agent: brief(MOCK_AGENTS.scout, "idle"), card: { kind: "agent", id: MOCK_AGENTS.scout.id } } },
    { text: "**Scout** now checks in every hour during the day. **Ledger** is waiting for your answer about the Figma seat, and **Atlas** is paused." },
  ];
}
