// AI-owned tasks (docs/AGENTS.md §2): a todo handed to Vixi or to an agent is worked on in the background as a run of the
// owner's carrier automation. This file starts those runs (at hand-over, from the minutely sweep, when a slot frees),
// stops them (take-back, delete, reassign) and settles the todo when its run changes: running → the chat is linked;
// ok → done with the result line; needs_input / failed → shown on the row; skipped / paused → back to waiting.
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { automationRuns, automations, todos, userAgents } from "../../db/schema";
import { conflict, invalid } from "../../lib/errors";
import { type AutomationRow, cancelRuns, createRun, kickRun, type RunEvent, type RunRow } from "../automations/engine";
import { stripAskMarker } from "../automations/run";
import { localDate } from "../automations/tz";
import { userTime } from "../automations/user-time";
import { dtos, getTodo, type TodoRow, updateTodo } from "../todos";
import { type AgentRow, BUSY, capReached, carrierOf, publishAgent, syncCarrier, tasksCarrier } from "./index";

const now = (ctx: Pick<Ctx, "clock">) => new Date(ctx.clock.now());
/** Tasks one owner (Vixi, or one agent) works on at the same time; the rest wait their turn. */
export const MAX_PARALLEL_TASKS = 2;
/** Hand-offs in a row (an agent's run adding a task whose run adds a task ...) before a person has to start the next one. */
export const MAX_HANDOFF_DEPTH = 3;

const line = (s: string | null | undefined) => (stripAskMarker(s) ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null;
const dstr = (d: string | Date | null) => (d === null ? null : typeof d === "string" ? d : d.toISOString().slice(0, 10));
/** The day a task may start: its planned day, or for a repeating task its due day. None = now. */
const startDay = (t: Pick<TodoRow, "plannedFor" | "recurrence" | "dueDate">) => dstr(t.plannedFor) ?? (t.recurrence ? dstr(t.dueDate) : null);

async function setTodo(ctx: Ctx, t: Pick<TodoRow, "id" | "userId">, set: Partial<typeof todos.$inferInsert>, where = eq(todos.id, t.id)) {
  const [row] = await ctx.db.update(todos).set({ ...set, updatedAt: now(ctx) }).where(and(eq(todos.id, t.id), where)).returning({ id: todos.id });
  if (row) await ctx.events.event(t.userId, "todo.changed", { ids: [t.id], actor: "agent" });
  return !!row;
}

/** Runs of this todo that are on their way, working, or waiting for the person. */
async function liveRuns(ctx: Ctx, t: Pick<TodoRow, "id" | "userId">): Promise<RunRow[]> {
  return ctx.db.select().from(automationRuns).where(and(eq(automationRuns.userId, t.userId), inArray(automationRuns.status, [...BUSY, "needs_input"]), sql`${automationRuns.reason}->>'todoId' = ${t.id}`));
}
async function busyTasks(ctx: Ctx, carrierId: string): Promise<number> {
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(automationRuns)
    .where(and(eq(automationRuns.automationId, carrierId), inArray(automationRuns.status, BUSY), sql`${automationRuns.reason}->>'source' = 'task'`)) as [{ n: number }];
  return n;
}

export interface StartOpts {
  /** The run whose chat handed the task over (loop guard). */
  causedBy?: string | null;
  /** The person pressed Start / Retry: its planned day and the daily limit do not hold it back. */
  byPerson?: boolean;
}
/**
 * Starts the background work on a queued todo, or leaves it waiting: a later day, a paused agent, today's limit, or the
 * owner already working on MAX_PARALLEL_TASKS. Returns the run when one was started.
 */
export async function startTask(ctx: Ctx, t: TodoRow, o: StartOpts = {}): Promise<RunRow | null> {
  if (t.assignee !== "vixi" || t.doneAt || t.deletedAt || t.sessionId || t.runStatus !== "queued") return null;
  if (!o.byPerson) {
    const day = startDay(t);
    if (day && day > localDate(ctx.clock.now(), (await userTime(ctx, t.userId)).tz)) return null;
  }
  let agent: AgentRow | null = null;
  if (t.agentId) {
    [agent] = await ctx.db.select().from(userAgents).where(and(eq(userAgents.id, t.agentId), isNull(userAgents.deletedAt)));
    if (!agent) { await setTodo(ctx, t, { assignee: "me", agentId: null, runStatus: null, runSummary: null }); return null; } // its agent is gone: back to the person
    if (agent.state === "paused") return null;
    if (!o.byPerson && (await capReached(ctx, agent))) return null;
  }
  const carrier = agent ? (await carrierOf(ctx, agent.id)) ?? (await syncCarrier(ctx, agent)) : await tasksCarrier(ctx, t.userId);
  if ((await liveRuns(ctx, t)).some((r) => BUSY.includes(r.status))) return null;
  if ((await busyTasks(ctx, carrier.id)) >= MAX_PARALLEL_TASKS) return null;
  let depth = 0;
  if (o.causedBy) {
    const [p] = await ctx.db.select({ reason: automationRuns.reason }).from(automationRuns).where(eq(automationRuns.id, o.causedBy));
    depth = (typeof p?.reason?.depth === "number" ? p.reason.depth : 0) + 1;
    if (depth > MAX_HANDOFF_DEPTH) { await setTodo(ctx, t, { runStatus: "failed", runSummary: "Not started: too many hand-offs in a row. Press Retry to run it." }); return null; }
  }
  const run = await createRun(ctx, carrier, {
    reason: { source: "task", todoId: t.id, title: t.title.slice(0, 200), depth, ...(o.byPerson ? { actor: "user" } : {}), ...(o.causedBy ? { causedBy: o.causedBy } : {}) },
    dedupeKey: `${carrier.id}:task:${t.id}:${ctx.clock.now()}:${Math.random().toString(36).slice(2, 8)}`, manual: true,
  });
  if (!run) return null;
  await kickRun(ctx, run.id);
  if (agent) await publishAgent(ctx, t.userId, agent.id);
  return run;
}

/** Starts the next waiting tasks of one owner (an agent, or `null` = the main Vixi), oldest first. */
export async function startWaiting(ctx: Ctx, userId: string, agentId: string | null): Promise<number> {
  const rows = await ctx.db.select().from(todos).where(and(eq(todos.userId, userId), eq(todos.assignee, "vixi"), agentId ? eq(todos.agentId, agentId) : isNull(todos.agentId),
    eq(todos.runStatus, "queued"), isNull(todos.sessionId), isNull(todos.doneAt), isNull(todos.deletedAt))).orderBy(asc(todos.updatedAt)).limit(20);
  let n = 0;
  for (const t of rows) if (await startTask(ctx, t).catch(() => null)) n++;
  return n;
}

/** Minutely: tasks whose day came, that waited for a resumed agent or a new day's limit, or whose start got lost. */
export async function sweepTasks(ctx: Ctx): Promise<number> {
  const rows = await ctx.db.select().from(todos).where(and(eq(todos.assignee, "vixi"), eq(todos.runStatus, "queued"), isNull(todos.sessionId), isNull(todos.doneAt), isNull(todos.deletedAt),
    lt(todos.updatedAt, new Date(ctx.clock.now() - 45_000)))).orderBy(asc(todos.updatedAt)).limit(300);
  let n = 0;
  for (const t of rows) if (await startTask(ctx, t).catch((err) => { ctx.log.warn({ err: String(err), todoId: t.id }, "task start failed"); return null; })) n++;
  return n;
}

/** The todo is taken back, reassigned, ticked by the person or deleted: its live run stops (the caller rewrites the todo). */
export async function cancelTask(ctx: Ctx, t: TodoRow): Promise<void> {
  for (const r of await liveRuns(ctx, t)) {
    const [a] = await ctx.db.select().from(automations).where(eq(automations.id, r.automationId));
    if (a) { detached.add(r.id); try { await cancelRuns(ctx, a, [r.id]); } finally { detached.delete(r.id); } }
  }
}
/** Runs being cancelled because their todo changed owner: the run hook leaves that todo alone. */
const detached = new Set<string>();

/** POST /v1/todos/:id/run: start, or retry, the AI's work on a todo it owns. */
export async function runTodoNow(ctx: Ctx, userId: string, id: string) {
  const t = await getTodo(ctx, userId, id);
  if (t.assignee !== "vixi") throw invalid("Hand this task to Vixi or an agent first.");
  if (t.doneAt) throw invalid("This task is already done.");
  if ((await liveRuns(ctx, t)).some((r) => BUSY.includes(r.status))) throw conflict("This task is already being worked on.");
  if (t.agentId) {
    const [g] = await ctx.db.select({ name: userAgents.name, state: userAgents.state }).from(userAgents).where(and(eq(userAgents.id, t.agentId), isNull(userAgents.deletedAt)));
    if (g?.state === "paused") throw conflict(`${g.name} is paused. Resume it first.`);
  }
  await cancelTask(ctx, t); // an old question is dropped: this is a fresh attempt
  const [row] = await ctx.db.update(todos).set({ runStatus: "queued", sessionId: null, runSummary: null, updatedAt: now(ctx) }).where(eq(todos.id, t.id)).returning();
  await startTask(ctx, row!, { byPerson: true });
  const [cur] = await ctx.db.select().from(todos).where(eq(todos.id, t.id));
  await ctx.events.event(userId, "todo.changed", { ids: [t.id], actor: "user" });
  return (await dtos(ctx, [cur ?? row!]))[0]!;
}

/**
 * Every status change of a run of an agent's automation or a carrier (engine.emitRun): the task the run is for follows
 * it, the next waiting task starts when a slot frees, and the clients hear that the agent changed.
 */
export async function onRun(ctx: Ctx, a: AutomationRow, e: RunEvent): Promise<void> {
  const [r] = await ctx.db.select().from(automationRuns).where(eq(automationRuns.id, e.runId));
  const todoId = r && r.reason?.source === "task" && typeof r.reason.todoId === "string" ? r.reason.todoId : null;
  if (r && todoId && !detached.has(r.id)) {
    const [t] = await ctx.db.select().from(todos).where(and(eq(todos.id, todoId), eq(todos.userId, a.userId), isNull(todos.deletedAt)));
    // Only while the todo still belongs to this run's owner and is not finished.
    if (t && t.assignee === "vixi" && (t.agentId ?? null) === (a.agentId ?? null) && !t.doneAt) await settle(ctx, a, r, t, e.status);
  }
  if (a.agentId) await publishAgent(ctx, a.userId, a.agentId);
  // A task run ended (or stopped waiting for a slot): the owner's next waiting task may start.
  if (a.system && r?.reason?.source === "task" && !BUSY.includes(e.status)) await startWaiting(ctx, a.userId, a.agentId ?? null).catch(() => undefined);
}

async function settle(ctx: Ctx, a: AutomationRow, r: RunRow, t: TodoRow, status: RunRow["status"]) {
  switch (status) {
    case "queued": case "waking": return;
    case "running": await setTodo(ctx, t, { runStatus: "running", ...(r.sessionId ? { sessionId: r.sessionId } : {}) }); return;
    case "ok": case "silent":
      // Through the todo service: a repeating task makes its next one, the change is logged (undo), triggers fire.
      await ctx.db.update(todos).set({ runSummary: line(r.summary) ?? "Done", ...(r.sessionId ? { sessionId: r.sessionId } : {}) }).where(eq(todos.id, t.id));
      await updateTodo(ctx, t.userId, t.id, { done: true }, { actor: "agent", sessionId: r.sessionId, causedBy: r.id });
      return;
    case "needs_input": await setTodo(ctx, t, { runStatus: "needs_input", runSummary: line(r.summary) ?? "Needs you to continue", ...(r.sessionId ? { sessionId: r.sessionId } : {}) }); return;
    case "failed": await setTodo(ctx, t, { runStatus: "failed", runSummary: line(r.error ?? r.summary) ?? "Something went wrong" }); return;
    case "missed": await setTodo(ctx, t, { runStatus: "failed", runSummary: "Vixi's computer could not be reached. Press Retry." }); return;
    // Not started (paused agent, today's limit): it waits and the sweep starts it again.
    case "skipped": await setTodo(ctx, t, { runStatus: "queued", sessionId: null, runSummary: line(r.error) }); return;
    case "cancelled": {
      // Stopped because its agent was paused: back to waiting. Stopped by the person: it stays theirs to retry.
      const paused = a.agentId ? (await ctx.db.select({ state: userAgents.state }).from(userAgents).where(eq(userAgents.id, a.agentId)))[0]?.state === "paused" : false;
      if (paused) await setTodo(ctx, t, { runStatus: "queued", sessionId: null, runSummary: null });
      else await setTodo(ctx, t, { runStatus: "failed", runSummary: "Stopped" });
      return;
    }
  }
}
