// Personal always-on agents (docs/AGENTS.md). An agent is a row in `user_agents`; everything it does is an automation run:
// its hidden carrier automation (`system: "agent"`) owns check-ins, task runs and messages, its routines are ordinary
// automations with `agentId`. So queueing, start retries, catch-up, failed-turn continuation, needs-you, Stop and quiet
// hours are the automation engine's. This file: CRUD, the carrier, pause / resume / delete, wake, memory, the live summary,
// activity, needs-you, and the run guard (paused / daily limit). Task runs: ./tasks.ts. The run prompt: ./prompt.ts.
import {
  AGENT_DEFAULTS, AGENT_LIMITS, AGENT_MEMORY_MAX, UserAgentInput, UserAgentPatch, type AgentActivityDto, type AgentWakeKind, type AutomationAction, type NeedsYouDto,
  type Trigger, type UserAgentDto,
} from "@hermes/protocol";
import { and, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { automationRuns, automations, todos, userAgents } from "../../db/schema";
import { conflict, HttpError, invalid, notFound } from "../../lib/errors";
import { isUuid, schemaInvalid } from "../../lib/validate";
import { type AutoActor, type AutomationRow, cancelRuns, createRun, deleteAutomation, kickRun, publishChanged, runDto, type RunEvent, type RunRow, schedule } from "../automations/engine";
import { pushRaw } from "../automations/run";
import { localDate, startOfLocalDay } from "../automations/tz";
import { userTime } from "../automations/user-time";
import { effectivePlan } from "../plan";

export type AgentRow = typeof userAgents.$inferSelect;
const now = (ctx: Pick<Ctx, "clock">) => new Date(ctx.clock.now());

/** Statuses of a run that really started (they count toward the daily limit). */
const STARTED: RunRow["status"][] = ["waking", "running", "ok", "silent", "needs_input", "failed", "cancelled"];
/** A run that is on its way or working. */
export const BUSY: RunRow["status"][] = ["queued", "waking", "running"];
/** How long an unanswered question stays in "Needs you". */
const NEEDS_YOU_MS = 14 * 86_400_000;

// ───────────── limits ─────────────

export async function agentLimits(ctx: Ctx, userId: string) {
  return (await effectivePlan(ctx.db, userId, ctx.clock.now())) === "free" ? AGENT_LIMITS.free : AGENT_LIMITS.paid;
}
const limitErr = (m: string, d: Record<string, unknown>) => new HttpError(403, "upgrade_required", m, d);

// ───────────── the carrier ─────────────

/** A stable minute (0-29) from the agent's id, so a person's agents do not all wake at :00. */
function minuteOf(id: string): number { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 30; }
/**
 * The carrier's trigger: the check-in as a daytime cron (07:00-22:59 in the person's zone), or a webhook trigger with no
 * secret (it can never fire on its own) when check-ins are off.
 */
export function checkinTrigger(g: Pick<AgentRow, "id" | "checkinMin">, tz: string): Trigger {
  const m = minuteOf(g.id);
  switch (g.checkinMin) {
    case 30: return { type: "cron", cron: `${m},${m + 30} 7-22 * * *`, tz };
    case 60: return { type: "cron", cron: `${m} 7-22 * * *`, tz };
    case 240: return { type: "cron", cron: `${m} 8,12,16,20 * * *`, tz };
    case 1440: return { type: "cron", cron: `${m} 9 * * *`, tz };
    default: return { type: "webhook" };
  }
}
const carrierAction = (g: AgentRow): AutomationAction => ({ deliver: g.deliver, silentOk: true, mode: g.mode, ...(g.node ? { node: g.node } : {}) });

export async function carrierOf(ctx: Ctx, agentId: string): Promise<AutomationRow | null> {
  const [c] = await ctx.db.select().from(automations).where(and(eq(automations.agentId, agentId), eq(automations.system, "agent"), isNull(automations.deletedAt)));
  return c ?? null;
}
/** Creates the agent's carrier or brings it in step with the agent (name, check-in, mode, paused), and (re)schedules it. */
export async function syncCarrier(ctx: Ctx, g: AgentRow): Promise<AutomationRow> {
  const { tz } = await userTime(ctx, g.userId);
  const values = { name: g.name, icon: g.emoji.slice(0, 40), trigger: checkinTrigger(g, tz), action: carrierAction(g), state: g.state === "paused" ? "paused" as const : "active" as const, tz, updatedAt: now(ctx) };
  let c = await carrierOf(ctx, g.id);
  if (!c) {
    [c] = await ctx.db.insert(automations).values({ userId: g.userId, kind: "agent", showOnCalendar: false, catchUp: false, createdBy: "user", agentId: g.id, system: "agent", createdAt: now(ctx), ...values })
      .onConflictDoNothing().returning();
    c ??= (await carrierOf(ctx, g.id))!;
  } else [c] = await ctx.db.update(automations).set(values).where(eq(automations.id, c.id)).returning();
  return schedule(ctx, c!);
}
/** The person's carrier for tasks handed to the main Vixi (no agent): created on first use. */
export async function tasksCarrier(ctx: Ctx, userId: string): Promise<AutomationRow> {
  const find = async () => (await ctx.db.select().from(automations).where(and(eq(automations.userId, userId), eq(automations.system, "tasks"), isNull(automations.deletedAt))))[0];
  let c = await find();
  if (c) return c;
  const { tz } = await userTime(ctx, userId);
  [c] = await ctx.db.insert(automations).values({ userId, name: "Vixi", kind: "agent", trigger: { type: "webhook" }, action: { deliver: "app", silentOk: true }, state: "active", tz,
    showOnCalendar: false, catchUp: false, createdBy: "user", system: "tasks", createdAt: now(ctx), updatedAt: now(ctx) }).onConflictDoNothing().returning();
  return c ?? (await find())!;
}
/** The agent's automations: its carrier and its routines. */
async function automationsOf(ctx: Ctx, agentId: string): Promise<AutomationRow[]> {
  return ctx.db.select().from(automations).where(and(eq(automations.agentId, agentId), isNull(automations.deletedAt)));
}

// ───────────── reads ─────────────

/** `ref` is the agent's id, or (with `byName`, the agent-facing routes) its name, case-insensitive. */
export async function getAgent(ctx: Ctx, userId: string, ref: string, o: { byName?: boolean } = {}): Promise<AgentRow> {
  const base = and(eq(userAgents.userId, userId), isNull(userAgents.deletedAt));
  if (isUuid(ref)) {
    const [g] = await ctx.db.select().from(userAgents).where(and(base, eq(userAgents.id, ref)));
    if (g) return g;
  }
  if (o.byName) {
    const all = await ctx.db.select().from(userAgents).where(base);
    const want = ref.trim().toLowerCase();
    const g = all.find((x) => x.name.toLowerCase() === want);
    if (g) return g;
    throw notFound(all.length ? `No agent named “${ref.slice(0, 40)}”. The agents are: ${all.map((x) => x.name).join(", ")}.` : "The user has no agents yet. Create one first (agent_manage, action create).");
  }
  throw notFound("No such agent");
}
/** The agent whose run this chat belongs to (an agent's own tools: remember, self). */
export async function agentForSession(ctx: Ctx, userId: string, sessionId: string | null | undefined): Promise<AgentRow | null> {
  if (!sessionId) return null;
  const [r] = await ctx.db.select({ agentId: automations.agentId }).from(automationRuns).innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(eq(automationRuns.userId, userId), eq(automationRuns.sessionId, sessionId))).limit(1);
  if (!r?.agentId) return null;
  const [g] = await ctx.db.select().from(userAgents).where(and(eq(userAgents.id, r.agentId), eq(userAgents.userId, userId), isNull(userAgents.deletedAt)));
  return g ?? null;
}

/** Why a run woke the agent (the carrier's runs by their reason; a routine's run is always "routine"). */
export function wakeKind(a: Pick<AutomationRow, "system">, reason: Record<string, unknown> | null): AgentWakeKind {
  if (!a.system) return "routine";
  const s = reason?.source;
  return s === "task" ? "task" : s === "message" ? "message" : s === "manual" ? "manual" : a.system === "tasks" ? "task" : "checkin";
}
function wakeTitle(a: Pick<AutomationRow, "system" | "name">, reason: Record<string, unknown> | null): string {
  const kind = wakeKind(a, reason);
  if (kind === "routine") return a.name;
  if (kind === "task") return typeof reason?.title === "string" && reason.title ? reason.title : "Task";
  if (kind === "message") return typeof reason?.message === "string" ? reason.message.replace(/\s+/g, " ").slice(0, 120) : "Message";
  return "Check-in";
}
const todoIdOf = (reason: Record<string, unknown> | null) => (typeof reason?.todoId === "string" ? reason.todoId : null);

interface Usage { runs: number; costCents: number }
/** Runs that started today (the person's local day) and what they cost, per automation. */
async function usageToday(ctx: Ctx, userId: string, automationIds: string[]): Promise<Map<string, Usage>> {
  const out = new Map<string, Usage>();
  if (!automationIds.length) return out;
  const { tz } = await userTime(ctx, userId);
  const dayStart = new Date(startOfLocalDay(localDate(ctx.clock.now(), tz), tz));
  const rows = await ctx.db.select({ id: automationRuns.automationId, n: sql<number>`count(*)::int`, cost: sql<number>`coalesce(sum(${automationRuns.costCents}), 0)::int` }).from(automationRuns)
    .where(and(eq(automationRuns.userId, userId), inArray(automationRuns.automationId, automationIds), inArray(automationRuns.status, STARTED), gte(automationRuns.firedAt, dayStart)))
    .groupBy(automationRuns.automationId);
  for (const r of rows) out.set(r.id, { runs: r.n, costCents: r.cost });
  return out;
}
const capHit = (g: Pick<AgentRow, "dailyRuns" | "dailyBudgetCents">, u: Usage) => u.runs >= g.dailyRuns || (g.dailyBudgetCents !== null && u.costCents >= g.dailyBudgetCents);
/** Today's use of one agent across its carrier and routines. */
export async function agentUsage(ctx: Ctx, g: AgentRow): Promise<Usage & { capReached: boolean }> {
  const ids = (await automationsOf(ctx, g.id)).map((a) => a.id);
  const u = [...(await usageToday(ctx, g.userId, ids)).values()].reduce<Usage>((s, x) => ({ runs: s.runs + x.runs, costCents: s.costCents + x.costCents }), { runs: 0, costCents: 0 });
  return { ...u, capReached: capHit(g, u) };
}

/** DTOs with the live summary, a handful of queries for the whole roster. */
export async function agentDtos(ctx: Ctx, userId: string, rows: AgentRow[]): Promise<UserAgentDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((g) => g.id);
  const autos = await ctx.db.select().from(automations).where(and(eq(automations.userId, userId), inArray(automations.agentId, ids), isNull(automations.deletedAt)));
  const autoIds = autos.map((a) => a.id);
  const byAuto = new Map(autos.map((a) => [a.id, a]));
  const [live, usage, open] = await Promise.all([
    autoIds.length ? ctx.db.select().from(automationRuns).where(and(eq(automationRuns.userId, userId), inArray(automationRuns.automationId, autoIds),
      inArray(automationRuns.status, [...BUSY, "needs_input"]), gte(automationRuns.createdAt, new Date(ctx.clock.now() - NEEDS_YOU_MS)))).orderBy(desc(automationRuns.createdAt)).limit(200) : [],
    usageToday(ctx, userId, autoIds),
    ctx.db.select({ id: todos.agentId, n: sql<number>`count(*)::int` }).from(todos)
      .where(and(eq(todos.userId, userId), inArray(todos.agentId, ids), isNull(todos.doneAt), isNull(todos.deletedAt))).groupBy(todos.agentId),
  ]);
  const openBy = new Map(open.map((o) => [o.id, o.n]));
  return rows.map((g) => {
    const mine = autos.filter((a) => a.agentId === g.id);
    const mineIds = new Set(mine.map((a) => a.id));
    const runs = live.filter((r) => mineIds.has(r.automationId));
    // A run that is working wins over one still waiting in line.
    const busy = runs.find((r) => r.status === "running") ?? runs.find((r) => r.status === "waking") ?? runs.find((r) => r.status === "queued") ?? null;
    const asks = runs.find((r) => r.status === "needs_input") ?? null;
    const u = mine.reduce<Usage>((s, a) => { const x = usage.get(a.id); return x ? { runs: s.runs + x.runs, costCents: s.costCents + x.costCents } : s; }, { runs: 0, costCents: 0 });
    const next = mine.filter((a) => a.state === "active" && a.nextRunAt).map((a) => a.nextRunAt!.getTime()).sort((x, y) => x - y)[0];
    const last = mine.filter((a) => a.lastRunAt).sort((x, y) => y.lastRunAt!.getTime() - x.lastRunAt!.getTime())[0];
    const a = (r: RunRow) => byAuto.get(r.automationId)!;
    return {
      id: g.id, name: g.name, emoji: g.emoji, color: g.color, role: g.role, instructions: g.instructions, state: g.state, mode: g.mode, checkinMin: g.checkinMin,
      dailyRuns: g.dailyRuns, dailyBudgetCents: g.dailyBudgetCents, node: g.node, deliver: g.deliver, memory: g.memory, memoryUpdatedAt: g.memoryUpdatedAt?.toISOString() ?? null, memoryBy: g.memoryBy,
      status: g.state === "paused" ? "paused" : asks ? "needs_you" : busy ? "working" : "idle",
      liveRun: busy ? { runId: busy.id, automationId: busy.automationId, sessionId: busy.sessionId, kind: wakeKind(a(busy), busy.reason), title: wakeTitle(a(busy), busy.reason), startedAt: (busy.firedAt ?? busy.createdAt).toISOString() } : null,
      needsYou: asks ? { runId: asks.id, automationId: asks.automationId, sessionId: asks.sessionId, question: asks.summary ?? "Needs you to continue", at: (asks.firedAt ?? asks.createdAt).toISOString() } : null,
      nextWakeAt: g.state === "paused" || next === undefined ? null : new Date(next).toISOString(),
      lastActiveAt: last?.lastRunAt?.toISOString() ?? null, lastSummary: last?.lastSummary ?? null,
      openTasks: openBy.get(g.id) ?? 0, routines: mine.filter((x) => !x.system).length, runsToday: u.runs, costTodayCents: u.costCents, capReached: capHit(g, u),
      createdBy: g.createdBy, createdAt: g.createdAt.toISOString(), updatedAt: g.updatedAt.toISOString(),
    } satisfies UserAgentDto;
  });
}
export async function agentDto(ctx: Ctx, g: AgentRow): Promise<UserAgentDto> { return (await agentDtos(ctx, g.userId, [g]))[0]!; }
export async function listAgents(ctx: Ctx, userId: string): Promise<UserAgentDto[]> {
  const rows = await ctx.db.select().from(userAgents).where(and(eq(userAgents.userId, userId), isNull(userAgents.deletedAt))).orderBy(userAgents.createdAt);
  return agentDtos(ctx, userId, rows);
}
/** The compact list agent-facing answers carry next to todos (id → name). */
export async function agentNames(ctx: Ctx, userId: string): Promise<Array<{ id: string; name: string; emoji: string }>> {
  return ctx.db.select({ id: userAgents.id, name: userAgents.name, emoji: userAgents.emoji }).from(userAgents).where(and(eq(userAgents.userId, userId), isNull(userAgents.deletedAt))).orderBy(userAgents.createdAt);
}

export async function publishAgent(ctx: Ctx, userId: string, id: string, deleted = false) {
  await ctx.events.event(userId, "agent.changed", { id, ...(deleted ? { deleted: true } : {}) });
}

// ───────────── writes ─────────────

async function assertName(ctx: Ctx, userId: string, name: string, exceptId?: string) {
  if (name.trim().toLowerCase() === "self" || name.trim().toLowerCase() === "vixi") throw invalid(`An agent cannot be named “${name}”.`);
  const rows = await ctx.db.select({ id: userAgents.id, name: userAgents.name }).from(userAgents).where(and(eq(userAgents.userId, userId), isNull(userAgents.deletedAt), ...(exceptId ? [ne(userAgents.id, exceptId)] : [])));
  if (rows.some((r) => r.name.toLowerCase() === name.trim().toLowerCase())) throw conflict(`You already have an agent named “${name}”.`);
}
async function assertPlan(ctx: Ctx, userId: string, v: { checkinMin?: number | null; dailyRuns?: number }) {
  const L = await agentLimits(ctx, userId);
  if (v.checkinMin != null && v.checkinMin < L.checkinMin) throw limitErr(`Your plan lets an agent check in at most every ${L.checkinMin >= 60 ? `${L.checkinMin / 60} hours` : `${L.checkinMin} minutes`}.`, { minCheckinMin: L.checkinMin });
  if (v.dailyRuns !== undefined && v.dailyRuns > L.dailyRunsMax) throw limitErr(`Your plan allows up to ${L.dailyRunsMax} runs a day for one agent.`, { dailyRunsMax: L.dailyRunsMax });
  return L;
}

export async function createAgent(ctx: Ctx, userId: string, raw: unknown, a: AutoActor): Promise<UserAgentDto> {
  const p = UserAgentInput.safeParse(raw);
  if (!p.success) throw schemaInvalid(p.error);
  const b = p.data;
  const L = await assertPlan(ctx, userId, { checkinMin: b.checkinMin, dailyRuns: b.dailyRuns });
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(userAgents).where(and(eq(userAgents.userId, userId), isNull(userAgents.deletedAt))) as [{ n: number }];
  if (n >= L.agents) throw limitErr(L.agents === 1 ? "Your plan includes one agent. Upgrade to add more." : `You can have up to ${L.agents} agents.`, { limit: L.agents });
  await assertName(ctx, userId, b.name);
  const [g] = await ctx.db.insert(userAgents).values({
    userId, name: b.name, emoji: b.emoji ?? AGENT_DEFAULTS.emoji, color: b.color ?? null, role: b.role ?? "", instructions: b.instructions ?? "", state: b.paused ? "paused" : "active",
    mode: b.mode ?? AGENT_DEFAULTS.mode, checkinMin: b.checkinMin === undefined ? Math.max(AGENT_DEFAULTS.checkinMin ?? 0, L.checkinMin) : b.checkinMin,
    dailyRuns: Math.min(b.dailyRuns ?? AGENT_DEFAULTS.dailyRuns, L.dailyRunsMax), dailyBudgetCents: b.dailyBudgetCents ?? null, node: b.node ?? null, deliver: b.deliver ?? "app",
    memory: b.memory ?? "", ...(b.memory ? { memoryUpdatedAt: now(ctx), memoryBy: a.actor === "user" ? "user" as const : "agent" as const } : {}),
    createdBy: a.actor === "user" ? "user" : "agent", sourceSessionId: a.sessionId ?? null, createdAt: now(ctx), updatedAt: now(ctx),
  }).returning();
  await syncCarrier(ctx, g!);
  await publishAgent(ctx, userId, g!.id);
  return agentDto(ctx, g!);
}

export async function updateAgent(ctx: Ctx, userId: string, id: string, raw: unknown, a: AutoActor): Promise<UserAgentDto> {
  const before = await getAgent(ctx, userId, id);
  const p = UserAgentPatch.safeParse(raw);
  if (!p.success) throw schemaInvalid(p.error);
  const b = p.data;
  await assertPlan(ctx, userId, { checkinMin: b.checkinMin !== undefined && b.checkinMin !== before.checkinMin ? b.checkinMin : undefined, dailyRuns: b.dailyRuns !== undefined && b.dailyRuns !== before.dailyRuns ? b.dailyRuns : undefined });
  if (b.name !== undefined && b.name.toLowerCase() !== before.name.toLowerCase()) await assertName(ctx, userId, b.name, id);
  const [g] = await ctx.db.update(userAgents).set({
    ...(b.name !== undefined ? { name: b.name } : {}), ...(b.emoji !== undefined ? { emoji: b.emoji } : {}), ...(b.color !== undefined ? { color: b.color } : {}),
    ...(b.role !== undefined ? { role: b.role } : {}), ...(b.instructions !== undefined ? { instructions: b.instructions } : {}), ...(b.mode !== undefined ? { mode: b.mode } : {}),
    ...(b.checkinMin !== undefined ? { checkinMin: b.checkinMin } : {}), ...(b.dailyRuns !== undefined ? { dailyRuns: b.dailyRuns, capNotifiedOn: null } : {}),
    ...(b.dailyBudgetCents !== undefined ? { dailyBudgetCents: b.dailyBudgetCents, capNotifiedOn: null } : {}), ...(b.node !== undefined ? { node: b.node } : {}), ...(b.deliver !== undefined ? { deliver: b.deliver } : {}),
    ...(b.memory !== undefined && b.memory !== before.memory ? { memory: b.memory, memoryUpdatedAt: now(ctx), memoryBy: a.actor === "user" ? "user" as const : "agent" as const } : {}),
    updatedAt: now(ctx),
  }).where(eq(userAgents.id, id)).returning();
  await syncCarrier(ctx, g!);
  await publishAgent(ctx, userId, id);
  // A raised limit lets waiting tasks start now.
  if (b.dailyRuns !== undefined || b.dailyBudgetCents !== undefined) await hooks.startWaiting?.(ctx, userId, id).catch(() => undefined);
  return agentDto(ctx, g!);
}

/** The agent's own notes: `append` adds one dated line (the oldest lines go when it is full), `text` replaces everything. */
export async function remember(ctx: Ctx, userId: string, id: string, b: { append?: string; text?: string }, by: "user" | "agent"): Promise<{ ok: true; memoryChars: number }> {
  const g = await getAgent(ctx, userId, id);
  let memory = g.memory;
  if (b.text !== undefined) memory = b.text.slice(0, AGENT_MEMORY_MAX);
  else if (b.append) {
    const { tz } = await userTime(ctx, userId);
    memory = `${memory.trimEnd()}${memory.trim() ? "\n" : ""}- [${localDate(ctx.clock.now(), tz)}] ${b.append.replace(/\s+/g, " ").trim()}`;
    while (memory.length > AGENT_MEMORY_MAX) { const cut = memory.indexOf("\n"); if (cut < 0) { memory = memory.slice(-AGENT_MEMORY_MAX); break; } memory = memory.slice(cut + 1); }
  }
  await ctx.db.update(userAgents).set({ memory, memoryUpdatedAt: now(ctx), memoryBy: by, updatedAt: now(ctx) }).where(eq(userAgents.id, g.id));
  await publishAgent(ctx, userId, g.id);
  return { ok: true, memoryChars: memory.length };
}

/** Stops whatever of the agent is on its way or working. Unanswered questions stay unless `all`. */
async function stopRuns(ctx: Ctx, g: AgentRow, all = false): Promise<number> {
  let n = 0;
  for (const a of await automationsOf(ctx, g.id)) {
    const live = await ctx.db.select({ id: automationRuns.id }).from(automationRuns).where(and(eq(automationRuns.automationId, a.id), inArray(automationRuns.status, all ? [...BUSY, "needs_input"] : BUSY)));
    if (live.length) n += (await cancelRuns(ctx, a, live.map((r) => r.id))).length;
  }
  return n;
}
export async function stopAgent(ctx: Ctx, userId: string, id: string): Promise<{ cancelled: number }> {
  const g = await getAgent(ctx, userId, id);
  const cancelled = await stopRuns(ctx, g);
  await publishAgent(ctx, userId, g.id);
  return { cancelled };
}

/**
 * Pause stops everything: the state flips first (so nothing new starts and a stopped task goes back to waiting), live runs
 * are cancelled, the check-in and every active routine are held (`held_by_agent`, so resume restores exactly those).
 */
export async function pauseAgent(ctx: Ctx, userId: string, id: string): Promise<UserAgentDto> {
  const before = await getAgent(ctx, userId, id);
  const [g] = await ctx.db.update(userAgents).set({ state: "paused", updatedAt: now(ctx) }).where(eq(userAgents.id, before.id)).returning();
  await syncCarrier(ctx, g!);
  for (const a of await automationsOf(ctx, g!.id)) {
    if (a.system || a.state !== "active") continue;
    const [row] = await ctx.db.update(automations).set({ state: "paused", heldByAgent: true, updatedAt: now(ctx) }).where(eq(automations.id, a.id)).returning();
    await schedule(ctx, row!);
    await publishChanged(ctx, userId, a.id);
  }
  await stopRuns(ctx, g!);
  await publishAgent(ctx, userId, g!.id);
  return agentDto(ctx, g!);
}
export async function resumeAgent(ctx: Ctx, userId: string, id: string): Promise<UserAgentDto> {
  const before = await getAgent(ctx, userId, id);
  const [g] = await ctx.db.update(userAgents).set({ state: "active", updatedAt: now(ctx) }).where(eq(userAgents.id, before.id)).returning();
  await syncCarrier(ctx, g!);
  for (const a of await automationsOf(ctx, g!.id)) {
    if (a.system || !a.heldByAgent) continue;
    const [row] = await ctx.db.update(automations).set({ state: "active", heldByAgent: false, error: null, updatedAt: now(ctx) }).where(eq(automations.id, a.id)).returning();
    await schedule(ctx, row!);
    await publishChanged(ctx, userId, a.id);
  }
  await publishAgent(ctx, userId, g!.id);
  await hooks.startWaiting?.(ctx, userId, g!.id).catch((err) => ctx.log.warn({ err: String(err), agentId: g!.id }, "agent resume: tasks not started"));
  return agentDto(ctx, g!);
}

/** Delete: its runs stop, its routines and carrier go, its open tasks come back to the person. */
export async function deleteAgent(ctx: Ctx, userId: string, id: string, a: AutoActor): Promise<{ ok: true }> {
  const g = await getAgent(ctx, userId, id);
  await ctx.db.update(userAgents).set({ state: "paused", deletedAt: now(ctx), updatedAt: now(ctx) }).where(eq(userAgents.id, g.id));
  const back = await ctx.db.update(todos).set({ assignee: "me", agentId: null, sessionId: null, runStatus: null, runSummary: null, updatedAt: now(ctx) })
    .where(and(eq(todos.userId, userId), eq(todos.agentId, g.id), isNull(todos.doneAt))).returning({ id: todos.id });
  await stopRuns(ctx, g, true);
  for (const x of await automationsOf(ctx, g.id)) {
    if (x.system) {
      const [row] = await ctx.db.update(automations).set({ state: "paused", deletedAt: now(ctx), updatedAt: now(ctx) }).where(eq(automations.id, x.id)).returning();
      await schedule(ctx, row!); // drops its delayed job
    } else await deleteAutomation(ctx, userId, x.id, a).catch((err) => ctx.log.warn({ err: String(err), automationId: x.id }, "agent delete: routine not deleted"));
  }
  if (back.length) await ctx.events.event(userId, "todo.changed", { ids: back.map((t) => t.id), actor: a.actor });
  await publishAgent(ctx, userId, g.id, true);
  return { ok: true };
}

/** Wake it now: with `message` the run is that request, without it a check-in. The person asking is never capped. */
export async function wakeAgent(ctx: Ctx, userId: string, id: string, o: { message?: string; actor: AutoActor["actor"]; from?: string | null; causedBy?: string | null }): Promise<AgentActivityDto> {
  const g = await getAgent(ctx, userId, id);
  if (g.state === "paused") throw conflict(`${g.name} is paused. Resume it first.`);
  const c = await syncCarrier(ctx, g);
  // Loop guard: agents waking each other in a chain stop after a few hops (a person's wake starts at 0).
  let depth = 0;
  if (o.causedBy) {
    const [p] = await ctx.db.select({ reason: automationRuns.reason }).from(automationRuns).where(eq(automationRuns.id, o.causedBy));
    depth = (typeof p?.reason?.depth === "number" ? p.reason.depth : 0) + 1;
    if (depth > 3) throw conflict("Too many agent hand-offs in a row. Tell the user instead.");
  }
  const reason = o.message ? { source: "message", message: o.message, actor: o.actor, depth, ...(o.from ? { from: o.from } : {}) } : { source: "manual", actor: o.actor, depth };
  const r = await createRun(ctx, c, { reason, dedupeKey: `${c.id}:${reason.source}:${ctx.clock.now()}:${Math.random().toString(36).slice(2, 8)}`, manual: true });
  await kickRun(ctx, r!.id);
  await publishAgent(ctx, userId, g.id);
  return activityDto(c, r!);
}

// ───────────── activity + needs you ─────────────

function activityDto(a: AutomationRow, r: RunRow): AgentActivityDto {
  return { ...runDto(r), kind: wakeKind(a, r.reason), title: wakeTitle(a, r.reason), routineId: a.system ? null : a.id, todoId: todoIdOf(r.reason) };
}
export async function agentActivity(ctx: Ctx, userId: string, id: string, limit = 50): Promise<AgentActivityDto[]> {
  const g = await getAgent(ctx, userId, id);
  const autos = await automationsOf(ctx, g.id);
  if (!autos.length) return [];
  const by = new Map(autos.map((a) => [a.id, a]));
  const rows = await ctx.db.select().from(automationRuns).where(and(eq(automationRuns.userId, userId), inArray(automationRuns.automationId, autos.map((a) => a.id))))
    .orderBy(desc(automationRuns.createdAt)).limit(Math.min(Math.max(limit, 1), 200) * 2);
  // A check-in that did not start (the agent was busy or at its limit) is noise, not activity.
  return rows.filter((r) => !(r.status === "skipped" && wakeKind(by.get(r.automationId)!, r.reason) === "checkin")).slice(0, Math.min(Math.max(limit, 1), 200)).map((r) => activityDto(by.get(r.automationId)!, r));
}

/** Everything waiting for the person: every run that asked a question (agents, tasks handed to Vixi, plain automations). */
export async function needsYou(ctx: Ctx, userId: string): Promise<NeedsYouDto[]> {
  const rows = await ctx.db.select({ r: automationRuns, a: automations }).from(automationRuns).innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(eq(automationRuns.userId, userId), eq(automationRuns.status, "needs_input"), isNull(automations.deletedAt), gte(automationRuns.createdAt, new Date(ctx.clock.now() - NEEDS_YOU_MS))))
    .orderBy(desc(automationRuns.createdAt)).limit(50);
  const ids = [...new Set(rows.map((x) => x.a.agentId).filter((x): x is string => !!x))];
  const names = ids.length ? await ctx.db.select({ id: userAgents.id, name: userAgents.name, emoji: userAgents.emoji }).from(userAgents).where(inArray(userAgents.id, ids)) : [];
  const by = new Map(names.map((n) => [n.id, n]));
  return rows.map(({ r, a }) => {
    const g = a.agentId ? by.get(a.agentId) : undefined;
    return { runId: r.id, automationId: a.id, agentId: a.agentId, name: g?.name ?? a.name, emoji: g?.emoji ?? a.icon, question: r.summary ?? "Needs you to continue",
      sessionId: r.sessionId, todoId: todoIdOf(r.reason), at: (r.firedAt ?? r.createdAt).toISOString() };
  });
}

// ───────────── the run guard (automations/run.ts executeRun) ─────────────

/** One "limit reached" push per local day. */
async function notifyCap(ctx: Ctx, g: AgentRow) {
  const { tz } = await userTime(ctx, g.userId);
  const today = localDate(ctx.clock.now(), tz);
  const [first] = await ctx.db.update(userAgents).set({ capNotifiedOn: today }).where(and(eq(userAgents.id, g.id), sql`${userAgents.capNotifiedOn} is distinct from ${today}`)).returning({ id: userAgents.id });
  if (!first) return;
  await pushRaw(ctx, { userId: g.userId, title: g.name, body: `Reached today's limit of ${g.dailyRuns} runs. It picks up again tomorrow, or raise the limit.`, url: `/app/agents/${g.id}`, kind: "agent_limit", data: { agentId: g.id } });
  await publishAgent(ctx, g.userId, g.id);
}
/** True (and the person is told once) when the agent has used up today. */
export async function capReached(ctx: Ctx, g: AgentRow): Promise<boolean> {
  if (!(await agentUsage(ctx, g)).capReached) return false;
  await notifyCap(ctx, g).catch(() => undefined);
  return true;
}

/**
 * Why a run of an agent's automation must not start now, or null. Paused: nothing starts. The daily limit holds
 * everything the agent starts on its own; a run the person asked for by hand is never capped. A check-in while the
 * agent is already working is dropped (the work it would look for is being done).
 */
export async function runGuard(ctx: Ctx, a: AutomationRow, r: RunRow): Promise<string | null> {
  if (!a.agentId) return null; // the main Vixi's tasks carrier: no agent, no cap
  const [g] = await ctx.db.select().from(userAgents).where(eq(userAgents.id, a.agentId));
  if (!g || g.deletedAt) return "the agent was deleted";
  if (g.state === "paused") return "the agent is paused";
  if (a.kind === "reminder") return null;
  const source = r.reason?.source;
  const byPerson = (source === "manual" || source === "message") && r.reason?.actor === "user";
  if (!byPerson) {
    // This run is already `waking` with fired_at set, so it is in today's count.
    const u = await agentUsage(ctx, g);
    if (u.runs > g.dailyRuns || (g.dailyBudgetCents !== null && u.costCents >= g.dailyBudgetCents)) { await notifyCap(ctx, g).catch(() => undefined); return "today's limit is reached"; }
  }
  if (a.system === "agent" && source === "schedule") {
    const ids = (await automationsOf(ctx, g.id)).map((x) => x.id);
    const [busy] = await ctx.db.select({ id: automationRuns.id }).from(automationRuns).where(and(inArray(automationRuns.automationId, ids), inArray(automationRuns.status, ["waking", "running"]), ne(automationRuns.id, r.id))).limit(1);
    if (busy) return "busy with other work";
  }
  return null;
}

// ───────────── hooks from ./tasks.ts (no import cycle) ─────────────

export interface AgentHooks {
  /** Starts tasks that waited for this agent (resume, a raised limit). */
  startWaiting?: (ctx: Ctx, userId: string, agentId: string | null) => Promise<unknown>;
}
const hooks: AgentHooks = {};
export function setAgentHooks(h: AgentHooks) { Object.assign(hooks, h); }
export type { RunEvent };
