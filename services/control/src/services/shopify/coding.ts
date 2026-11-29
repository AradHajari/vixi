// Coding tasks (docs/SHOPIFY.md "Agent tokens and coding tasks"): Hermes hands long coding work to a connected Claude Code /
// Codex over the shop MCP. Queue → atomic claim → progress → done/failed/cancelled, with orphan handling.
// This module does not import agents.ts (agents.ts imports it), so agent liveness is computed here from the table.
import {
  AGENT_CONNECTED_WINDOW_MS, CODING_TASK_LOST_AFTER_MS, CodingTaskCreate,
  type AgentKind, type CodingTask,
} from "@hermes/protocol";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { shopifyAgentConnections, shopifyCodingTasks, shopifyStores } from "../../db/schema";
import { CHANNEL_PREFIX } from "../../lib/events";
import { writeAudit } from "../audit";
import { notifyUser, workUrl } from "../notify";
import type { ClientIdentity, ShopBinding, ToolContent } from "./types";

type TaskRow = typeof shopifyCodingTasks.$inferSelect;
const T = shopifyCodingTasks;
const A = shopifyAgentConnections;

export const CODING_POLL_MS = 1000;
export const CODING_WAIT_MAX_S = 25;
export const CODING_STATUS_WAIT_MAX_S = 120;
export const MAX_QUEUED_PER_STORE = 20;
/** A queued task with no connected agent able to take it for this long is cancelled by the sweep. */
export const QUEUED_STALE_MS = 15 * 60_000;
const MAX_PROGRESS_ENTRIES = 200;
const MAX_TEXT = 2000;
const MAX_RESULT = 20_000;

let sleepImpl: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));
/** Test hook: replace the 1 s poll sleep. */
export function setCodingSleep(fn: ((ms: number) => Promise<void>) | null) { sleepImpl = fn ?? ((ms) => new Promise((r) => setTimeout(r, ms))); }

const cancelKey = (taskId: string) => `${CHANNEL_PREFIX}:shopify:cancel:${taskId}`;

export function emitShopifyEvent(ctx: Ctx, userId: string, kind: "shopify_agent" | "shopify_coding_task" | "shopify_store", body: unknown) {
  return ctx.events.event(userId, kind, body);
}

/* ---------------------------------------------------------------- DTO */

async function loadTasks(ctx: Ctx, where: ReturnType<typeof and>, limit = 100): Promise<CodingTask[]> {
  const rows = await ctx.db.select({ t: T, shop: shopifyStores.shop, a: { id: A.id, kind: A.kind, label: A.label } }).from(T)
    .innerJoin(shopifyStores, eq(shopifyStores.id, T.storeId))
    .leftJoin(A, eq(A.id, T.claimedBy))
    .where(where).orderBy(desc(T.createdAt)).limit(limit);
  return rows.map((r) => taskDto(r.t, r.shop, r.a?.id ? { id: r.a.id, kind: r.a.kind, label: r.a.label } : null));
}

function taskDto(t: TaskRow, shop: string, claimer: { id: string; kind: AgentKind; label: string } | null): CodingTask {
  return {
    id: t.id, storeId: t.storeId, shop, title: t.title, brief: t.brief, preferredKind: t.preferredKind ?? null, status: t.status,
    claimedBy: claimer, progress: (t.progress as Array<{ at: string; text: string }>) ?? [], result: t.result, error: t.error,
    createdAt: t.createdAt.toISOString(), claimedAt: t.claimedAt?.toISOString() ?? null, finishedAt: t.finishedAt?.toISOString() ?? null,
  };
}

export async function getTask(ctx: Ctx, userId: string, id: string): Promise<CodingTask | null> {
  const [t] = await loadTasks(ctx, and(eq(T.id, id), eq(T.userId, userId)), 1);
  return t ?? null;
}

async function emitTask(ctx: Ctx, userId: string, id: string) {
  const t = await getTask(ctx, userId, id);
  if (t) await emitShopifyEvent(ctx, userId, "shopify_coding_task", t);
  return t;
}

/** GET /v1/shopify/coding-tasks. Applies the orphan sweep first. */
export async function listCodingTasks(ctx: Ctx, userId: string, storeId?: string): Promise<CodingTask[]> {
  await sweepLostCodingTasks(ctx, { userId, storeId });
  return loadTasks(ctx, and(eq(T.userId, userId), storeId ? eq(T.storeId, storeId) : undefined));
}

/* ---------------------------------------------------------------- agents (liveness) */

async function eligibleAgents(ctx: Ctx, storeId: string, kind: AgentKind | null, connectedOnly: boolean) {
  const rows = await ctx.db.select().from(A).where(and(eq(A.storeId, storeId), isNull(A.revokedAt), kind ? eq(A.kind, kind) : undefined));
  const now = ctx.clock.now();
  return connectedOnly ? rows.filter((r) => r.lastSeenAt && now - r.lastSeenAt.getTime() <= AGENT_CONNECTED_WINDOW_MS) : rows;
}

async function heartbeat(ctx: Ctx, agentId: string, tool?: string) {
  await ctx.db.update(A).set({ lastSeenAt: new Date(ctx.clock.now()), ...(tool ? { lastToolName: tool } : {}) }).where(and(eq(A.id, agentId), isNull(A.revokedAt)));
}

/* ---------------------------------------------------------------- finishing */

async function finish(ctx: Ctx, t: TaskRow, status: "done" | "failed" | "cancelled", patch: { result?: string | null; error?: string | null }, opts: { actor: string; action?: string; notify?: boolean; from?: Array<TaskRow["status"]> }): Promise<boolean> {
  const now = new Date(ctx.clock.now());
  const res = await ctx.db.update(T).set({ status, result: patch.result ?? null, error: patch.error ?? null, finishedAt: now, updatedAt: now })
    .where(and(eq(T.id, t.id), inArray(T.status, opts.from ?? ["queued", "claimed"]))).returning({ id: T.id });
  if (!res.length) return false;
  await ctx.redis.del(cancelKey(t.id)).catch(() => undefined);
  if (opts.action) await writeAudit(ctx.db, { userId: t.userId, actor: opts.actor, action: opts.action, target: t.id, meta: { storeId: t.storeId, title: t.title, status, error: patch.error ?? undefined } });
  const dto = await emitTask(ctx, t.userId, t.id);
  if (opts.notify && dto) {
    const done = status === "done";
    await notifyUser(ctx, t.userId, {
      kind: "shopify_coding_task",
      subject: done ? `Coding task finished: ${t.title}` : `Coding task failed: ${t.title}`,
      text: done ? (patch.result ?? "Your coding agent finished the task.").slice(0, 400) : `${patch.error ?? "The task failed."}`.slice(0, 400),
      url: workUrl(ctx, "connections"),
      data: { taskId: t.id, storeId: t.storeId, status },
    }).catch(() => undefined);
  }
  return true;
}

/** Claimed tasks whose agent went quiet for CODING_TASK_LOST_AFTER_MS fail as agent_lost; stale unservable queued tasks cancel. */
export async function sweepLostCodingTasks(ctx: Ctx, scope: { userId?: string; storeId?: string } = {}): Promise<{ lost: number; cancelled: number }> {
  const now = ctx.clock.now();
  const filter = and(scope.userId ? eq(T.userId, scope.userId) : undefined, scope.storeId ? eq(T.storeId, scope.storeId) : undefined);
  const claimed = await ctx.db.select({ t: T, seen: A.lastSeenAt, revoked: A.revokedAt, aid: A.id }).from(T)
    .leftJoin(A, eq(A.id, T.claimedBy)).where(and(eq(T.status, "claimed"), filter));
  let lost = 0;
  for (const r of claimed) {
    const last = Math.max(r.seen?.getTime() ?? 0, r.t.claimedAt?.getTime() ?? 0);
    const gone = !r.aid || !!r.revoked;
    if (!gone && now - last <= CODING_TASK_LOST_AFTER_MS) continue;
    if (await finish(ctx, r.t, "failed", { error: gone ? "agent_revoked" : "agent_lost" }, { actor: "system", action: "shopify.coding.fail", notify: !gone, from: ["claimed"] })) lost++;
  }
  let cancelled = 0;
  const queued = await ctx.db.select().from(T).where(and(eq(T.status, "queued"), filter));
  for (const t of queued) {
    if (now - t.createdAt.getTime() < QUEUED_STALE_MS) continue;
    if ((await eligibleAgents(ctx, t.storeId, t.preferredKind ?? null, true)).length) continue;
    if (await finish(ctx, t, "cancelled", { error: "no_agent_available" }, { actor: "system", action: "shopify.coding.cancel", from: ["queued"] })) cancelled++;
  }
  return { lost, cancelled };
}

/** After revoking agents: their claimed tasks fail `reason`; queued tasks nobody left can take are cancelled. */
export async function releaseTasksForAgents(ctx: Ctx, agents: Array<{ id: string; userId: string; storeId: string; kind: AgentKind }>, reason: string): Promise<void> {
  if (!agents.length) return;
  const claimed = await ctx.db.select().from(T).where(and(eq(T.status, "claimed"), inArray(T.claimedBy, agents.map((a) => a.id))));
  for (const t of claimed) await finish(ctx, t, "failed", { error: reason }, { actor: "system", action: "shopify.coding.fail", from: ["claimed"] });
  for (const storeId of new Set(agents.map((a) => a.storeId))) {
    const remaining = await eligibleAgents(ctx, storeId, null, false);
    const queued = await ctx.db.select().from(T).where(and(eq(T.storeId, storeId), eq(T.status, "queued")));
    for (const t of queued) {
      const can = remaining.some((r) => !t.preferredKind || r.kind === t.preferredKind);
      if (!can) await finish(ctx, t, "cancelled", { error: "no_agent_available" }, { actor: "system", action: "shopify.coding.cancel", from: ["queued"] });
    }
  }
}

/* ---------------------------------------------------------------- Hermes side */

export async function agentsStatus(ctx: Ctx, userId: string, storeId: string) {
  const rows = await ctx.db.select().from(A).where(and(eq(A.storeId, storeId), eq(A.userId, userId), isNull(A.revokedAt))).orderBy(asc(A.createdAt));
  const now = ctx.clock.now();
  const agents = rows.map((r) => ({
    id: r.id, kind: r.kind, label: r.label, lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
    connected: !!r.lastSeenAt && now - r.lastSeenAt.getTime() <= AGENT_CONNECTED_WINDOW_MS,
  }));
  return { agents, anyConnected: agents.some((a) => a.connected) };
}

export type DelegateResult = { delegated: true; task: CodingTask } | { delegated: false; reason: "no_agent_connected" | "queue_full" | "invalid"; message: string };

export async function delegateTask(ctx: Ctx, b: ShopBinding, input: unknown, actor = "hermes"): Promise<DelegateResult> {
  const parsed = CodingTaskCreate.safeParse(input);
  if (!parsed.success) return { delegated: false, reason: "invalid", message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  const v = parsed.data;
  if (!(await eligibleAgents(ctx, b.storeId, v.preferredKind ?? null, true)).length) {
    return { delegated: false, reason: "no_agent_connected", message: v.preferredKind ? `No connected ${v.preferredKind === "codex" ? "Codex" : "Claude Code"} agent for this store. Do the work yourself.` : "No coding agent is connected to this store. Do the work yourself." };
  }
  const open = await ctx.db.select({ id: T.id }).from(T).where(and(eq(T.storeId, b.storeId), eq(T.status, "queued")));
  if (open.length >= MAX_QUEUED_PER_STORE) return { delegated: false, reason: "queue_full", message: "Too many coding tasks are already waiting." };
  const [row] = await ctx.db.insert(T).values({
    userId: b.userId, storeId: b.storeId, title: v.title, brief: v.brief, preferredKind: v.preferredKind ?? null,
    createdAt: new Date(ctx.clock.now()), updatedAt: new Date(ctx.clock.now()),
  }).returning();
  await writeAudit(ctx.db, { userId: b.userId, actor, action: "shopify.coding.delegate", target: row!.id, meta: { storeId: b.storeId, shop: b.shop, title: v.title, preferredKind: v.preferredKind ?? null } });
  const task = (await emitTask(ctx, b.userId, row!.id))!;
  return { delegated: true, task };
}

/** Cancel: queued → cancelled now; claimed → flagged, the agent sees `cancelled:true` on its next call. */
export async function cancelTask(ctx: Ctx, userId: string, id: string, actor = "user"): Promise<CodingTask | null> {
  const [t] = await ctx.db.select().from(T).where(and(eq(T.id, id), eq(T.userId, userId)));
  if (!t) return null;
  if (t.status === "queued") await finish(ctx, t, "cancelled", { error: "cancelled_by_user" }, { actor, action: "shopify.coding.cancel", from: ["queued"] });
  else if (t.status === "claimed") {
    await ctx.redis.set(cancelKey(id), "1", "EX", 7 * 86400);
    await pushProgress(ctx, id, "Cancellation requested");
    await writeAudit(ctx.db, { userId, actor, action: "shopify.coding.cancel", target: id, meta: { storeId: t.storeId, requested: true } });
    await emitTask(ctx, userId, id);
  }
  return getTask(ctx, userId, id);
}

async function pushProgress(ctx: Ctx, id: string, text: string) {
  const at = new Date(ctx.clock.now()).toISOString();
  const t = text.slice(0, MAX_TEXT);
  await ctx.db.update(T).set({
    progress: sql`(case when jsonb_array_length(${T.progress}) >= ${MAX_PROGRESS_ENTRIES} then ${T.progress} - 0 else ${T.progress} end) || jsonb_build_array(jsonb_build_object('at', ${at}::text, 'text', ${t}::text))`,
    updatedAt: new Date(ctx.clock.now()),
  }).where(and(eq(T.id, id), eq(T.status, "claimed")));
}

/* ---------------------------------------------------------------- external agent side */

/** Atomic claim of the oldest queued task this agent can take. */
export async function claimNext(ctx: Ctx, agent: { id: string; kind: AgentKind; storeId: string }): Promise<string | null> {
  const at = new Date(ctx.clock.now()).toISOString();
  const res = await ctx.db.execute(sql`
    UPDATE shopify_coding_tasks SET status = 'claimed', claimed_by = ${agent.id}::uuid, claimed_at = ${at}::timestamptz, updated_at = ${at}::timestamptz
    WHERE id = (SELECT id FROM shopify_coding_tasks
                WHERE status = 'queued' AND store_id = ${agent.storeId}::uuid AND (preferred_kind IS NULL OR preferred_kind = ${agent.kind})
                ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
      AND status = 'queued' RETURNING id`);
  const rows = res as unknown as Array<{ id: string }>;
  return rows[0]?.id ?? null;
}

async function agentWait(ctx: Ctx, client: ClientIdentity, waitS: number): Promise<ToolContent> {
  const agent = await loadAgent(ctx, client);
  if (!agent) return fail("unauthorized", "Agent token is no longer valid");
  const polls = Math.max(1, Math.round((Math.min(Math.max(waitS, 0), CODING_WAIT_MAX_S) * 1000) / CODING_POLL_MS));
  for (let i = 0; i < polls; i++) {
    if (i === 0 || i % 10 === 0) await heartbeat(ctx, agent.id, "coding_task_wait");
    await sweepLostCodingTasks(ctx, { storeId: agent.storeId });
    // Cancelled while claimed by me: acknowledge and tell the agent to stop.
    const mine = await ctx.db.select().from(T).where(and(eq(T.claimedBy, agent.id), eq(T.status, "claimed")));
    const cancelledIds: string[] = [];
    for (const t of mine) {
      if (await ctx.redis.get(cancelKey(t.id))) {
        await finish(ctx, t, "cancelled", { error: "cancelled_by_user" }, { actor: agent.kind, action: "shopify.coding.cancel", from: ["claimed"] });
        cancelledIds.push(t.id);
      }
    }
    if (cancelledIds.length) return ok({ task: null, cancelled: true, cancelled_task_ids: cancelledIds });
    const resumed = mine.find((t) => !cancelledIds.includes(t.id));
    const id = resumed?.id ?? (await claimNext(ctx, agent));
    if (id) {
      const task = await getTask(ctx, agent.userId, id);
      if (task) {
        if (!resumed) {
          await writeAudit(ctx.db, { userId: agent.userId, actor: agent.kind, action: "shopify.coding.claim", target: id, meta: { agentConnectionId: agent.id, label: agent.label } });
          await emitTask(ctx, agent.userId, id);
        }
        return ok({ task: { id: task.id, title: task.title, brief: task.brief, shop: task.shop, preferredKind: task.preferredKind, createdAt: task.createdAt, claimedAt: task.claimedAt, resumed: !!resumed },
          next: "Do the work, call coding_task_progress at least every 2 minutes, then coding_task_complete or coding_task_fail." });
      }
    }
    if (i < polls - 1) await sleepImpl(CODING_POLL_MS);
  }
  return ok({ task: null });
}

async function loadAgent(ctx: Ctx, client: ClientIdentity) {
  if (!client.agentConnectionId) return null;
  const [a] = await ctx.db.select().from(A).where(and(eq(A.id, client.agentConnectionId), isNull(A.revokedAt)));
  return a ?? null;
}

async function ownTask(ctx: Ctx, agent: { id: string }, taskId: unknown): Promise<{ t: TaskRow } | { err: ToolContent }> {
  if (typeof taskId !== "string" || !/^[0-9a-f-]{36}$/i.test(taskId)) return { err: fail("invalid", "task_id must be a task id") };
  const [t] = await ctx.db.select().from(T).where(eq(T.id, taskId));
  if (!t || t.claimedBy !== agent.id) return { err: fail("not_your_task", "That task is not claimed by this agent") };
  if (t.status !== "claimed") return { err: fail("task_closed", `The task is already ${t.status}`) };
  return { t };
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function agentUpdate(ctx: Ctx, client: ClientIdentity, name: string, args: Record<string, unknown>): Promise<ToolContent> {
  const agent = await loadAgent(ctx, client);
  if (!agent) return fail("unauthorized", "Agent token is no longer valid");
  const own = await ownTask(ctx, agent, args.task_id);
  if ("err" in own) return own.err;
  const t = own.t;
  await heartbeat(ctx, agent.id, name);
  const cancelRequested = !!(await ctx.redis.get(cancelKey(t.id)));
  if (name === "coding_task_progress") {
    const text = str(args.text, MAX_TEXT);
    if (!text) return fail("invalid", "text is required");
    if (cancelRequested) {
      await finish(ctx, t, "cancelled", { error: "cancelled_by_user" }, { actor: agent.kind, action: "shopify.coding.cancel", from: ["claimed"] });
      return ok({ ok: true, cancelled: true, message: "The user cancelled this task. Stop work." });
    }
    await pushProgress(ctx, t.id, text);
    await emitTask(ctx, t.userId, t.id);
    return ok({ ok: true, cancelled: false });
  }
  if (name === "coding_task_complete") {
    const summary = str(args.summary, MAX_RESULT);
    if (!summary) return fail("invalid", "summary is required");
    const details = str(args.details, MAX_RESULT);
    const result = (details ? `${summary}\n\n${details}` : summary).slice(0, MAX_RESULT);
    await finish(ctx, t, "done", { result }, { actor: agent.kind, action: "shopify.coding.complete", notify: true, from: ["claimed"] });
    return ok({ ok: true, status: "done" });
  }
  const error = str(args.error, MAX_TEXT);
  if (!error) return fail("invalid", "error is required");
  await finish(ctx, t, "failed", { error }, { actor: agent.kind, action: "shopify.coding.fail", notify: true, from: ["claimed"] });
  return ok({ ok: true, status: "failed" });
}

/* ---------------------------------------------------------------- tools */

const ok = (data: Record<string, unknown>): ToolContent => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
const fail = (code: string, message: string): ToolContent => { const d = { ok: false, error: { code, message } }; return { content: [{ type: "text", text: JSON.stringify(d) }], structuredContent: d, isError: true }; };

const taskId = { type: "string", description: "Task id" };

export const CODING_TOOLS_HERMES = [
  {
    name: "coding_agents_status", title: "Connected coding agents",
    description: "Which coding agents (Claude Code, Codex) the user has connected to this store, and whether any is online now.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "coding_task_delegate", title: "Hand a coding task to the user's coding agent",
    description: "Queue a long coding job (theme code, an app, scripts) for the user's connected coding agent. Refuses with {delegated:false, reason:\"no_agent_connected\"} when none is online: then do the work yourself, never ask the user to paste code. Verify the result yourself before reporting it.",
    inputSchema: { type: "object", properties: {
      title: { type: "string", description: "Short title (3-200 chars)" },
      brief: { type: "string", description: "Full self-contained instructions (10-12000 chars)" },
      preferred_kind: { type: "string", enum: ["claude_code", "codex"] },
    }, required: ["title", "brief"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "coding_task_status", title: "Coding task status",
    description: "Status, progress notes and result of a delegated task. With wait_s (max 120) it waits until the task's status or progress changes.",
    inputSchema: { type: "object", properties: { task_id: taskId, wait_s: { type: "integer", minimum: 0, maximum: CODING_STATUS_WAIT_MAX_S } }, required: ["task_id"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "coding_task_cancel", title: "Cancel a coding task",
    description: "Cancel a delegated task. A queued task is cancelled at once; a task the agent already started is told to stop.",
    inputSchema: { type: "object", properties: { task_id: taskId }, required: ["task_id"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

export const CODING_TOOLS_AGENT = [
  {
    name: "coding_task_wait", title: "Wait for a delegated coding task",
    description: "Long-poll (up to 25 s) for coding work Vixi AI's assistant delegated to you. Returns {task} (now yours) or {task:null}; call again when null. Calling it keeps you shown as connected.",
    inputSchema: { type: "object", properties: { wait_s: { type: "integer", minimum: 0, maximum: CODING_WAIT_MAX_S } }, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "coding_task_progress", title: "Report coding task progress",
    description: "Short progress note for the task you claimed. Send one at least every 2 minutes or the task is marked lost. If the response has cancelled:true, stop.",
    inputSchema: { type: "object", properties: { task_id: taskId, text: { type: "string", maxLength: MAX_TEXT } }, required: ["task_id", "text"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "coding_task_complete", title: "Finish a coding task",
    description: "Mark your task done with a summary of what you changed (files, commands run, how it was checked).",
    inputSchema: { type: "object", properties: { task_id: taskId, summary: { type: "string" }, details: { type: "string" } }, required: ["task_id", "summary"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "coding_task_fail", title: "Fail a coding task",
    description: "Mark your task failed and say why.",
    inputSchema: { type: "object", properties: { task_id: taskId, error: { type: "string" } }, required: ["task_id", "error"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

const HERMES_NAMES = new Set(CODING_TOOLS_HERMES.map((t) => t.name));
const AGENT_NAMES = new Set(CODING_TOOLS_AGENT.map((t) => t.name));
export const isCodingTool = (name: string) => HERMES_NAMES.has(name) || AGENT_NAMES.has(name);

export async function callCodingTool(ctx: Ctx, b: ShopBinding, client: ClientIdentity, name: string, args: Record<string, unknown> = {}): Promise<ToolContent> {
  try {
    if (HERMES_NAMES.has(name)) {
      if (client.kind !== "hermes") return fail("unknown_tool", `Unknown tool: ${name}`);
      switch (name) {
        case "coding_agents_status": return ok(await agentsStatus(ctx, b.userId, b.storeId));
        case "coding_task_delegate": {
          const r = await delegateTask(ctx, b, { title: args.title, brief: args.brief, ...(args.preferred_kind ? { preferredKind: args.preferred_kind } : {}) });
          return r.delegated ? ok({ delegated: true, task: r.task }) : ok({ delegated: false, reason: r.reason, message: r.message });
        }
        case "coding_task_status": return await hermesStatus(ctx, b, args);
        default: {
          const t = typeof args.task_id === "string" ? await cancelTask(ctx, b.userId, args.task_id, "hermes") : null;
          return t ? ok({ task: t }) : fail("not_found", "Unknown task");
        }
      }
    }
    if (AGENT_NAMES.has(name)) {
      if (!client.agentConnectionId || client.kind === "hermes") return fail("unknown_tool", `Unknown tool: ${name}`);
      if (name === "coding_task_wait") {
        const w = Number(args.wait_s ?? CODING_WAIT_MAX_S);
        return await agentWait(ctx, client, Number.isFinite(w) ? w : CODING_WAIT_MAX_S);
      }
      return await agentUpdate(ctx, client, name, args);
    }
  } catch (e) {
    ctx.log.error({ err: String(e), tool: name }, "coding tool failed");
    return fail("internal", "The coding task service had a problem. Try again.");
  }
  return fail("unknown_tool", `Unknown tool: ${name}`);
}

async function hermesStatus(ctx: Ctx, b: ShopBinding, args: Record<string, unknown>): Promise<ToolContent> {
  const id = typeof args.task_id === "string" ? args.task_id : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail("invalid", "task_id must be a task id");
  const w = Math.min(Math.max(Number(args.wait_s ?? 0) || 0, 0), CODING_STATUS_WAIT_MAX_S);
  await sweepLostCodingTasks(ctx, { userId: b.userId });
  let task = await getTask(ctx, b.userId, id);
  if (!task) return fail("not_found", "Unknown task");
  const start = { status: task.status, n: task.progress.length };
  const polls = Math.round((w * 1000) / CODING_POLL_MS);
  for (let i = 0; i < polls && !["done", "failed", "cancelled"].includes(task.status); i++) {
    if (task.status !== start.status || task.progress.length !== start.n) break;
    await sleepImpl(CODING_POLL_MS);
    await sweepLostCodingTasks(ctx, { userId: b.userId });
    task = (await getTask(ctx, b.userId, id)) ?? task;
  }
  return ok({ task });
}
