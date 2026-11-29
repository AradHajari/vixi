// Workspaces (docs/handoffs/workspaces-contract.md A): a named group of chats owned by one user, with a Vixi-maintained
// brief ({summary, done[], facts[]}, versioned), a next-up todo list (a normal Vixi todo list, linked by id) and a log
// (one entry per chat). Assignment lives in workspace_sessions (a chat can be assigned before the instance reports it).
// User wins: an agent/auto move is refused (409 user_choice) for 24 h after the user placed or removed that chat.
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../context";
import {
  chatSessions, todos, WORKSPACE_KINDS, WORKSPACE_STATUSES, type WorkspaceBriefJson,
  workspaceBriefVersions, workspaceLog, workspaces, workspaceSessions, workspaceSuggestions,
} from "../db/schema";
import { HttpError, notFound } from "../lib/errors";
import * as todoSvc from "./todos";
import { projectChats } from "../db/project-schema";
import { notInternalSession } from "./sessions";
import { redisKey } from "../lib/redis";

// ───────────── limits / schemas ─────────────

export const MAX_WORKSPACES = 200;
export const BRIEF_SUMMARY_MAX = 800;
export const BRIEF_DONE_MAX = 30;
export const BRIEF_FACTS_MAX = 20;
export const ITEM_MAX = 200;
export const LOG_SUMMARY_MAX = 600;
export const LOG_LIST_MAX = 10;
export const BRIEF_VERSIONS_KEPT = 30;
export const USER_CHOICE_MS = 24 * 3600_000;
const SUGGESTION_DAYS = 14;

const Item = z.string().trim().min(1).max(ITEM_MAX);
const SessionId = z.string().min(1).max(200);
const Emoji = z.string().trim().max(16).nullable();
const Color = z.string().trim().max(24).nullable();
const Name = z.string().trim().min(1).max(80);
const Kind = z.enum(WORKSPACE_KINDS);

export const BriefInput = z.object({
  summary: z.string().trim().max(BRIEF_SUMMARY_MAX).default(""),
  done: z.array(Item).max(200).default([]),
  facts: z.array(Item).max(100).default([]),
});
export const CreateBody = z.object({
  name: Name, emoji: Emoji.optional(), color: Color.optional(), kind: Kind.optional(), goal: z.string().trim().max(500).optional(),
  sessionIds: z.array(SessionId).max(100).optional(),
});
export const PatchBody = z.object({
  name: Name.optional(), emoji: Emoji.optional(), color: Color.optional(), kind: Kind.optional(), goal: z.string().trim().max(500).optional(),
  status: z.enum(WORKSPACE_STATUSES).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(),
});
export const BriefMerge = z.object({
  summary: z.string().trim().max(BRIEF_SUMMARY_MAX).optional(),
  doneAdd: z.array(Item).max(50).optional(), factsAdd: z.array(Item).max(50).optional(), factsRemove: z.array(z.string().trim().min(1).max(ITEM_MAX)).max(50).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});
export const LogBody = z.object({
  summary: z.string().trim().min(1).max(LOG_SUMMARY_MAX),
  done: z.array(Item).max(LOG_LIST_MAX).default([]), next: z.array(Item).max(LOG_LIST_MAX).default([]),
});
export const SuggestionBody = z.object({
  sessionId: SessionId, workspaceId: z.string().uuid().nullish(), newName: Name.nullish(), newEmoji: Emoji.optional(),
  relatedSessionIds: z.array(SessionId).max(20).default([]), confidence: z.number().min(0).max(1),
});

export type AddedBy = "user" | "agent" | "auto";
export interface Actor { kind: "user" | "agent"; sessionId?: string | null }

/** Trimmed, non-empty, deduped case-insensitively (first occurrence kept). */
function dedupe(xs: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of xs) {
    const x = raw.trim().slice(0, ITEM_MAX);
    const k = x.toLowerCase();
    if (!x || seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}
/** Applies the brief limits: done keeps the newest 30 (the end of the list), facts the newest 20. */
export function normalizeBrief(b: { summary?: string; done?: string[]; facts?: string[] }): WorkspaceBriefJson {
  return {
    summary: (b.summary ?? "").trim().slice(0, BRIEF_SUMMARY_MAX),
    done: dedupe(b.done ?? []).slice(-BRIEF_DONE_MAX),
    facts: dedupe(b.facts ?? []).slice(-BRIEF_FACTS_MAX),
  };
}
/** The agent's merge: summary replaces when given, done/facts append (deduped), factsRemove drops case-insensitively. */
export function mergeBrief(cur: WorkspaceBriefJson, m: z.infer<typeof BriefMerge>): WorkspaceBriefJson {
  const drop = new Set((m.factsRemove ?? []).map((x) => x.trim().toLowerCase()));
  return normalizeBrief({
    summary: m.summary ?? cur.summary,
    done: [...cur.done, ...(m.doneAdd ?? [])],
    facts: [...cur.facts.filter((f) => !drop.has(f.trim().toLowerCase())), ...(m.factsAdd ?? []).filter((f) => !drop.has(f.trim().toLowerCase()))],
  });
}

// ───────────── DTOs ─────────────

type WsRow = typeof workspaces.$inferSelect;
export interface WorkspaceSummary {
  id: string; name: string; emoji: string | null; color: string | null; kind: WsRow["kind"]; status: WsRow["status"]; goal: string;
  pinned: boolean; archived: boolean; sessionCount: number; openTodos: number; lastActiveAt: number; createdAt: number; todoListId: string | null;
}
export interface WorkspaceTodo { id: string; title: string; done: boolean; assignee: "me" | "vixi"; dueDate: string | null; sessionId: string | null }
export interface WorkspaceLogEntry { sessionId: string; title: string | null; summary: string; done: string[]; next: string[]; updatedAt: number }
export interface WorkspaceDetail extends WorkspaceSummary { brief: WorkspaceBriefJson; briefVersion: number; todos: WorkspaceTodo[]; log: WorkspaceLogEntry[] }
export interface SessionWorkspace { id: string; name: string; emoji: string | null; color: string | null; addedBy: AddedBy }
export interface WorkspaceSuggestion {
  sessionId: string; workspace: { id: string; name: string; emoji: string | null } | null; newName: string | null; newEmoji: string | null;
  relatedSessionIds: string[]; confidence: number; createdAt: number;
}

const sessionCountSql = sql<number>`(select count(*)::int from ${workspaceSessions} where ${workspaceSessions.workspaceId} = ${workspaces.id})`;
const openTodosSql = sql<number>`(select count(*)::int from ${todos} where ${todos.listId} = ${workspaces.todoListId} and ${todos.doneAt} is null and ${todos.deletedAt} is null)`;

function summaryOf(r: WsRow, sessionCount: number, openTodos: number): WorkspaceSummary {
  return {
    id: r.id, name: r.name, emoji: r.emoji, color: r.color, kind: r.kind, status: r.status, goal: r.goal, pinned: r.pinned, archived: !!r.archivedAt,
    sessionCount: Number(sessionCount) || 0, openTodos: Number(openTodos) || 0, lastActiveAt: r.lastActiveAt.getTime(), createdAt: r.createdAt.getTime(), todoListId: r.todoListId,
  };
}

async function summaries(ctx: Ctx, userId: string, where?: ReturnType<typeof and>, limit = MAX_WORKSPACES): Promise<Array<{ row: WsRow; summary: WorkspaceSummary }>> {
  const rows = await ctx.db.select({ w: workspaces, sessionCount: sessionCountSql, openTodos: openTodosSql }).from(workspaces)
    .where(and(eq(workspaces.userId, userId), where)).orderBy(desc(workspaces.pinned), desc(workspaces.lastActiveAt)).limit(limit);
  return rows.map((r) => ({ row: r.w, summary: summaryOf(r.w, r.sessionCount, r.openTodos) }));
}

/** Pinned first, then most recently active. */
export async function listWorkspaces(ctx: Ctx, userId: string, opts: { archived?: boolean } = {}): Promise<WorkspaceSummary[]> {
  return (await summaries(ctx, userId, opts.archived ? undefined : isNull(workspaces.archivedAt))).map((x) => x.summary);
}

async function getRow(ctx: Ctx, userId: string, id: string): Promise<WsRow> {
  if (!z.string().uuid().safeParse(id).success) throw notFound("No such workspace");
  const [r] = await ctx.db.select().from(workspaces).where(and(eq(workspaces.id, id), eq(workspaces.userId, userId)));
  if (!r) throw notFound("No such workspace");
  return r;
}

export async function getSummary(ctx: Ctx, userId: string, id: string): Promise<WorkspaceSummary> {
  const [x] = await summaries(ctx, userId, eq(workspaces.id, id), 1);
  if (!x) throw notFound("No such workspace");
  return x.summary;
}

/** Open todos (list order), then the `doneLimit` most recently done. */
async function workspaceTodos(ctx: Ctx, userId: string, listId: string | null, openLimit = 500, doneLimit = 10): Promise<WorkspaceTodo[]> {
  if (!listId) return [];
  const base = and(eq(todos.userId, userId), eq(todos.listId, listId), isNull(todos.deletedAt));
  const open = await ctx.db.select().from(todos).where(and(base, isNull(todos.doneAt))).orderBy(sql`${todos.sortKey} collate "C"`, asc(todos.createdAt)).limit(openLimit);
  const done = doneLimit ? await ctx.db.select().from(todos).where(and(base, isNotNull(todos.doneAt))).orderBy(desc(todos.doneAt)).limit(doneLimit) : [];
  return [...open, ...done].map((t) => ({
    id: t.id, title: t.title, done: !!t.doneAt, assignee: t.assignee, sessionId: t.sessionId,
    dueDate: t.dueDate === null ? null : typeof t.dueDate === "string" ? t.dueDate : new Date(t.dueDate as unknown as string).toISOString().slice(0, 10),
  }));
}

async function workspaceLogEntries(ctx: Ctx, userId: string, workspaceId: string, limit = 50, exclude?: string): Promise<WorkspaceLogEntry[]> {
  const rows = await ctx.db.select({ l: workspaceLog, title: chatSessions.title }).from(workspaceLog)
    .leftJoin(chatSessions, and(eq(chatSessions.userId, workspaceLog.userId), eq(chatSessions.id, workspaceLog.sessionId)))
    .where(and(eq(workspaceLog.userId, userId), eq(workspaceLog.workspaceId, workspaceId), exclude ? sql`${workspaceLog.sessionId} <> ${exclude}` : undefined))
    .orderBy(desc(workspaceLog.updatedAt)).limit(limit);
  return rows.map((r) => logDto(r.l, r.title));
}
const logDto = (l: typeof workspaceLog.$inferSelect, title: string | null): WorkspaceLogEntry =>
  ({ sessionId: l.sessionId, title: title ?? null, summary: l.summary, done: l.done, next: l.next, updatedAt: l.updatedAt.getTime() });

export async function getDetail(ctx: Ctx, userId: string, id: string): Promise<WorkspaceDetail> {
  const r = await getRow(ctx, userId, id);
  const [summary, todosOut, log] = await Promise.all([getSummary(ctx, userId, id), workspaceTodos(ctx, userId, r.todoListId), workspaceLogEntries(ctx, userId, id)]);
  return { ...summary, brief: r.brief, briefVersion: r.briefVersion, todos: todosOut, log };
}

async function emitUpdated(ctx: Ctx, userId: string, id: string) {
  try { await ctx.events.event(userId, "workspace.updated", { workspace: await getSummary(ctx, userId, id) }); } catch { /* deleted meanwhile */ }
}

// ───────────── CRUD ─────────────

const hex = (c: string | null | undefined) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : null);

/** Creates the workspace, its Vixi todo list (named after it, colour copied when it is a #rrggbb) and assigns `sessionIds`. */
export async function createWorkspace(ctx: Ctx, userId: string, b: z.infer<typeof CreateBody>, actor: Actor): Promise<WorkspaceDetail> {
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(workspaces).where(eq(workspaces.userId, userId)) as [{ n: number }];
  if (Number(n) >= MAX_WORKSPACES) throw new HttpError(409, "limit", `You can have up to ${MAX_WORKSPACES} workspaces.`);
  const list = await todoSvc.createList(ctx, userId, { name: b.name.slice(0, 120), color: hex(b.color) });
  const now = new Date(ctx.clock.now());
  const brief = normalizeBrief({});
  const [row] = await ctx.db.insert(workspaces).values({
    userId, name: b.name, emoji: b.emoji ?? null, color: b.color ?? null, kind: b.kind ?? "general", goal: b.goal ?? "",
    brief, todoListId: list.id, lastActiveAt: now, createdAt: now, updatedAt: now,
  }).returning();
  await ctx.db.insert(workspaceBriefVersions).values({ workspaceId: row!.id, version: 1, brief, actor: actor.kind, sessionId: actor.sessionId ?? null, createdAt: now });
  const by: AddedBy = actor.kind === "user" ? "user" : "agent";
  for (const sid of [...new Set(b.sessionIds ?? [])]) await assign(ctx, userId, sid, row!, by, { force: actor.kind === "user" });
  await emitUpdated(ctx, userId, row!.id);
  return getDetail(ctx, userId, row!.id);
}

export async function patchWorkspace(ctx: Ctx, userId: string, id: string, p: z.infer<typeof PatchBody>): Promise<WorkspaceDetail> {
  const r = await getRow(ctx, userId, id);
  const now = new Date(ctx.clock.now());
  await ctx.db.update(workspaces).set({
    ...(p.name !== undefined ? { name: p.name } : {}), ...(p.emoji !== undefined ? { emoji: p.emoji } : {}), ...(p.color !== undefined ? { color: p.color } : {}),
    ...(p.kind !== undefined ? { kind: p.kind } : {}), ...(p.goal !== undefined ? { goal: p.goal } : {}), ...(p.status !== undefined ? { status: p.status } : {}),
    ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
    ...(p.archived !== undefined ? { archivedAt: p.archived ? (r.archivedAt ?? now) : null } : {}),
    updatedAt: now,
  }).where(eq(workspaces.id, id));
  // Rename (and recolour) its todo list too; a list the user deleted or moved away is left alone.
  if (r.todoListId && (p.name !== undefined || (p.color !== undefined && hex(p.color)))) {
    await todoSvc.patchList(ctx, userId, r.todoListId, { ...(p.name !== undefined ? { name: p.name.slice(0, 120) } : {}), ...(hex(p.color) ? { color: hex(p.color) } : {}) })
      .catch((err) => ctx.log.warn({ err: String(err) }, "workspace todo list rename failed"));
  }
  await emitUpdated(ctx, userId, id);
  return getDetail(ctx, userId, id);
}

/** Chats stay (unassigned); log, versions and suggestions cascade; the todo list and its todos are kept (unlinked). */
export async function deleteWorkspace(ctx: Ctx, userId: string, id: string) {
  await getRow(ctx, userId, id);
  await ctx.db.delete(workspaces).where(and(eq(workspaces.id, id), eq(workspaces.userId, userId)));
  await ctx.events.event(userId, "workspace.deleted", { workspaceId: id });
  return { ok: true as const };
}

// ───────────── brief ─────────────

/** Writes a new brief version (conditional on `expectedVersion` when given: 409 version_conflict) and keeps the last 30. */
async function writeBrief(ctx: Ctx, userId: string, id: string, next: (cur: WsRow) => WorkspaceBriefJson, expectedVersion: number | undefined, actor: Actor): Promise<WorkspaceDetail> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await getRow(ctx, userId, id);
    if (expectedVersion !== undefined && expectedVersion !== cur.briefVersion) {
      throw new HttpError(409, "version_conflict", "The brief changed since you loaded it.", { currentVersion: cur.briefVersion });
    }
    const brief = next(cur);
    const version = cur.briefVersion + 1;
    const now = new Date(ctx.clock.now());
    const done = await ctx.db.update(workspaces).set({ brief, briefVersion: version, updatedAt: now })
      .where(and(eq(workspaces.id, id), eq(workspaces.briefVersion, cur.briefVersion))).returning({ id: workspaces.id });
    if (!done.length) {
      if (expectedVersion !== undefined) throw new HttpError(409, "version_conflict", "The brief changed since you loaded it.");
      continue; // raced with another writer: merge onto the newer brief
    }
    await ctx.db.insert(workspaceBriefVersions).values({ workspaceId: id, version, brief, actor: actor.kind, sessionId: actor.sessionId ?? null, createdAt: now }).onConflictDoNothing();
    await ctx.db.delete(workspaceBriefVersions).where(and(eq(workspaceBriefVersions.workspaceId, id), lt(workspaceBriefVersions.version, version - BRIEF_VERSIONS_KEPT + 1)));
    await emitUpdated(ctx, userId, id);
    return getDetail(ctx, userId, id);
  }
  throw new HttpError(409, "version_conflict", "The brief is changing too fast; try again.");
}

export function setBrief(ctx: Ctx, userId: string, id: string, brief: z.infer<typeof BriefInput>, expectedVersion: number | undefined, actor: Actor) {
  return writeBrief(ctx, userId, id, () => normalizeBrief(brief), expectedVersion, actor);
}
export function patchBrief(ctx: Ctx, userId: string, id: string, m: z.infer<typeof BriefMerge>, actor: Actor) {
  return writeBrief(ctx, userId, id, (cur) => mergeBrief(cur.brief, m), m.expectedVersion, actor);
}
export async function revertBrief(ctx: Ctx, userId: string, id: string, version: number, actor: Actor) {
  await getRow(ctx, userId, id);
  const [v] = await ctx.db.select().from(workspaceBriefVersions).where(and(eq(workspaceBriefVersions.workspaceId, id), eq(workspaceBriefVersions.version, version)));
  if (!v) throw notFound("No such brief version");
  return writeBrief(ctx, userId, id, () => normalizeBrief(v.brief), undefined, actor);
}
export async function briefVersions(ctx: Ctx, userId: string, id: string) {
  await getRow(ctx, userId, id);
  const rows = await ctx.db.select().from(workspaceBriefVersions).where(eq(workspaceBriefVersions.workspaceId, id)).orderBy(desc(workspaceBriefVersions.version)).limit(BRIEF_VERSIONS_KEPT);
  return rows.map((v) => ({ version: v.version, actor: v.actor, sessionId: v.sessionId, createdAt: v.createdAt.getTime(), brief: v.brief }));
}

// ───────────── assignment ─────────────

const choiceKey = (userId: string, sessionId: string) => redisKey("ws-user-choice", userId, sessionId);

/** Workspace of each given chat (absent = none). */
export async function workspacesForSessions(ctx: Ctx, userId: string, sessionIds: string[]): Promise<Map<string, SessionWorkspace>> {
  const out = new Map<string, SessionWorkspace>();
  if (!sessionIds.length) return out;
  const rows = await ctx.db.select({ sid: workspaceSessions.sessionId, addedBy: workspaceSessions.addedBy, id: workspaces.id, name: workspaces.name, emoji: workspaces.emoji, color: workspaces.color })
    .from(workspaceSessions).innerJoin(workspaces, eq(workspaces.id, workspaceSessions.workspaceId))
    .where(and(eq(workspaceSessions.userId, userId), inArray(workspaceSessions.sessionId, [...new Set(sessionIds)])));
  for (const r of rows) out.set(r.sid, { id: r.id, name: r.name, emoji: r.emoji, color: r.color, addedBy: r.addedBy });
  return out;
}

/** SQL filter on chat_sessions for `GET /v1/sessions?workspace=<uuid|none>`. */
/** SQL: the chat already belongs to a workspace or a project (no suggestion is computed, stored or shown for it). */
function filedSql(userIdCol: unknown, sessionIdCol: unknown) {
  return sql`(exists (select 1 from ${workspaceSessions} where ${workspaceSessions.userId} = ${userIdCol} and ${workspaceSessions.sessionId} = ${sessionIdCol})
    or exists (select 1 from ${projectChats} where ${projectChats.userId} = ${userIdCol} and ${projectChats.sessionId} = ${sessionIdCol}))`;
}

/** Whether the chat is in a workspace or a project. */
export async function chatIsFiled(ctx: Ctx, userId: string, sessionId: string): Promise<boolean> {
  const r = await ctx.db.execute(sql`select ${filedSql(sql`${userId}::uuid`, sql`${sessionId}`)} as filed`);
  const rows = (Array.isArray(r) ? r : (r as { rows?: unknown[] }).rows ?? []) as { filed?: boolean }[];
  return !!rows[0]?.filed;
}

export function sessionWorkspaceFilter(workspace: string, userIdCol: unknown, sessionIdCol: unknown) {
  const sub = sql`select 1 from ${workspaceSessions} where ${workspaceSessions.userId} = ${userIdCol} and ${workspaceSessions.sessionId} = ${sessionIdCol}`;
  return workspace === "none" ? sql`not exists (${sub})` : sql`exists (${sub} and ${workspaceSessions.workspaceId} = ${workspace}::uuid)`;
}

/** Bumps last_active_at of the workspaces holding these chats to their newest chat activity (session reports). */
export async function bumpWorkspacesForSessions(ctx: Ctx, userId: string, sessionIds: string[]) {
  if (!sessionIds.length) return;
  await ctx.db.execute(sql`update ${workspaces} w set last_active_at = greatest(w.last_active_at, coalesce((
      select max(c.last_active) from ${chatSessions} c join ${workspaceSessions} s on s.user_id = c.user_id and s.session_id = c.id
      where s.workspace_id = w.id), w.last_active_at))
    where w.user_id = ${userId} and w.id in (select workspace_id from ${workspaceSessions}
      where user_id = ${userId} and session_id in (${sql.join(sessionIds.map((s) => sql`${s}`), sql`, `)}))`);
}

async function assign(ctx: Ctx, userId: string, sessionId: string, target: WsRow | null, addedBy: AddedBy, opts: { force?: boolean } = {}): Promise<SessionWorkspace | null> {
  const [cur] = await ctx.db.select().from(workspaceSessions).where(and(eq(workspaceSessions.userId, userId), eq(workspaceSessions.sessionId, sessionId)));
  const targetId = target?.id ?? null;
  if (addedBy === "user") {
    await ctx.redis.set(choiceKey(userId, sessionId), targetId ?? "none", "PX", USER_CHOICE_MS).catch(() => null);
  } else if (!opts.force && (cur?.workspaceId ?? null) !== targetId) {
    // User wins: the user's own placement/removal in the last 24 h is not overridden by Vixi.
    const stored = await ctx.redis.get(choiceKey(userId, sessionId)).catch(() => null);
    const recentUser = cur?.addedBy === "user" && ctx.clock.now() - cur.addedAt.getTime() < USER_CHOICE_MS;
    if ((stored !== null && stored !== (targetId ?? "none")) || recentUser) {
      throw new HttpError(409, "user_choice", "The user placed this chat themselves; leave it where it is.");
    }
  }
  const now = new Date(ctx.clock.now());
  if (target) {
    if (cur?.workspaceId !== target.id || cur.addedBy !== addedBy) {
      await ctx.db.insert(workspaceSessions).values({ userId, sessionId, workspaceId: target.id, addedBy, addedAt: now })
        .onConflictDoUpdate({ target: [workspaceSessions.userId, workspaceSessions.sessionId], set: { workspaceId: target.id, addedBy, addedAt: now } });
    }
    await ctx.db.update(workspaces).set({ lastActiveAt: sql`greatest(${workspaces.lastActiveAt}, ${now.toISOString()}::timestamptz)` }).where(eq(workspaces.id, target.id));
  } else if (cur) {
    await ctx.db.delete(workspaceSessions).where(and(eq(workspaceSessions.userId, userId), eq(workspaceSessions.sessionId, sessionId)));
  }
  // An open (not dismissed) suggestion for this chat is settled by any explicit placement.
  await ctx.db.delete(workspaceSuggestions).where(and(eq(workspaceSuggestions.userId, userId), eq(workspaceSuggestions.sessionId, sessionId), isNull(workspaceSuggestions.dismissedAt)));
  const sw: SessionWorkspace | null = target ? { id: target.id, name: target.name, emoji: target.emoji, color: target.color, addedBy } : null;
  await ctx.events.event(userId, "session.workspace", { sessionId, workspace: sw });
  if (cur && cur.workspaceId !== targetId) await emitUpdated(ctx, userId, cur.workspaceId);
  if (target && cur?.workspaceId !== target.id) await emitUpdated(ctx, userId, target.id);
  return sw;
}

/** Puts a chat in a workspace (null = removes it). Agent/auto moves honour the user-wins rule (409 user_choice). */
export async function setSessionWorkspace(ctx: Ctx, userId: string, sessionId: string, workspaceId: string | null, addedBy: AddedBy) {
  const target = workspaceId ? await getRow(ctx, userId, workspaceId) : null;
  return { sessionId, workspace: await assign(ctx, userId, sessionId, target, addedBy) };
}

// ───────────── log ─────────────

export async function upsertLog(ctx: Ctx, userId: string, workspaceId: string, sessionId: string, b: z.infer<typeof LogBody>): Promise<WorkspaceLogEntry> {
  await getRow(ctx, userId, workspaceId);
  const now = new Date(ctx.clock.now());
  const v = { summary: b.summary, done: dedupe(b.done).slice(0, LOG_LIST_MAX), next: dedupe(b.next).slice(0, LOG_LIST_MAX), updatedAt: now };
  const [row] = await ctx.db.insert(workspaceLog).values({ userId, workspaceId, sessionId, ...v, createdAt: now })
    .onConflictDoUpdate({ target: [workspaceLog.workspaceId, workspaceLog.sessionId], set: v }).returning();
  const [c] = await ctx.db.select({ title: chatSessions.title }).from(chatSessions).where(and(eq(chatSessions.userId, userId), eq(chatSessions.id, sessionId)));
  await emitUpdated(ctx, userId, workspaceId);
  return logDto(row!, c?.title ?? null);
}

// ───────────── suggestions ─────────────

type SugRow = typeof workspaceSuggestions.$inferSelect;
function suggestionDto(r: SugRow, ws: { id: string; name: string; emoji: string | null } | null): WorkspaceSuggestion {
  return { sessionId: r.sessionId, workspace: ws, newName: r.newName, newEmoji: r.newEmoji, relatedSessionIds: r.relatedSessionIds, confidence: r.confidence, createdAt: r.createdAt.getTime() };
}

export async function listSuggestions(ctx: Ctx, userId: string, sessionId?: string): Promise<WorkspaceSuggestion[]> {
  const since = new Date(ctx.clock.now() - SUGGESTION_DAYS * 86400_000);
  const rows = await ctx.db.select({ s: workspaceSuggestions, id: workspaces.id, name: workspaces.name, emoji: workspaces.emoji }).from(workspaceSuggestions)
    .leftJoin(workspaces, eq(workspaces.id, workspaceSuggestions.workspaceId))
    .where(and(eq(workspaceSuggestions.userId, userId), isNull(workspaceSuggestions.dismissedAt), gte(workspaceSuggestions.createdAt, since),
      sql`not ${filedSql(workspaceSuggestions.userId, workspaceSuggestions.sessionId)}`,
      sessionId ? eq(workspaceSuggestions.sessionId, sessionId) : undefined))
    .orderBy(desc(workspaceSuggestions.createdAt)).limit(100);
  return rows.map((r) => suggestionDto(r.s, r.id ? { id: r.id, name: r.name!, emoji: r.emoji ?? null } : null));
}

/** The instance's suggestion; ignored (null) when the chat is already assigned or the user dismissed one for it. */
export async function createSuggestion(ctx: Ctx, userId: string, b: z.infer<typeof SuggestionBody>): Promise<WorkspaceSuggestion | null> {
  if (!b.workspaceId && !b.newName) throw new HttpError(400, "invalid", "workspaceId or newName is required");
  if (await chatIsFiled(ctx, userId, b.sessionId)) return null;
  const [prev] = await ctx.db.select().from(workspaceSuggestions).where(and(eq(workspaceSuggestions.userId, userId), eq(workspaceSuggestions.sessionId, b.sessionId)));
  if (prev?.dismissedAt) return null;
  const ws = b.workspaceId ? await getRow(ctx, userId, b.workspaceId) : null;
  const v = {
    workspaceId: ws?.id ?? null, newName: ws ? null : b.newName ?? null, newEmoji: ws ? null : b.newEmoji ?? null,
    relatedSessionIds: [...new Set(b.relatedSessionIds.filter((s) => s !== b.sessionId))], confidence: b.confidence, createdAt: new Date(ctx.clock.now()),
  };
  const [row] = await ctx.db.insert(workspaceSuggestions).values({ userId, sessionId: b.sessionId, ...v })
    .onConflictDoUpdate({ target: [workspaceSuggestions.userId, workspaceSuggestions.sessionId], set: v }).returning();
  const s = suggestionDto(row!, ws ? { id: ws.id, name: ws.name, emoji: ws.emoji } : null);
  await ctx.events.event(userId, "workspace.suggestion", { suggestion: s });
  return s;
}

async function openSuggestion(ctx: Ctx, userId: string, sessionId: string): Promise<SugRow> {
  const [r] = await ctx.db.select().from(workspaceSuggestions).where(and(eq(workspaceSuggestions.userId, userId), eq(workspaceSuggestions.sessionId, sessionId), isNull(workspaceSuggestions.dismissedAt)));
  if (!r) throw notFound("No such suggestion");
  return r;
}

/** Existing workspace: assigns the chat. New: creates it (name/emoji override) with the chat and its related chats. */
export async function acceptSuggestion(ctx: Ctx, userId: string, sessionId: string, o: { name?: string; emoji?: string }): Promise<WorkspaceDetail> {
  const s = await openSuggestion(ctx, userId, sessionId);
  if (s.workspaceId) {
    await setSessionWorkspace(ctx, userId, sessionId, s.workspaceId, "user");
    return getDetail(ctx, userId, s.workspaceId);
  }
  const name = (o.name ?? s.newName ?? "").trim();
  return createWorkspace(ctx, userId, CreateBody.parse({ name, emoji: o.emoji ?? s.newEmoji ?? null, sessionIds: [sessionId, ...s.relatedSessionIds] }), { kind: "user" });
}

export async function dismissSuggestion(ctx: Ctx, userId: string, sessionId: string) {
  const hit = await ctx.db.update(workspaceSuggestions).set({ dismissedAt: new Date(ctx.clock.now()) })
    .where(and(eq(workspaceSuggestions.userId, userId), eq(workspaceSuggestions.sessionId, sessionId))).returning({ sessionId: workspaceSuggestions.sessionId });
  if (!hit.length) throw notFound("Suggestion not found");
  return { ok: true as const };
}

// ───────────── instance views ─────────────

export async function listForInstance(ctx: Ctx, userId: string) {
  const xs = await summaries(ctx, userId, isNull(workspaces.archivedAt), 50);
  return xs.map(({ row }) => ({ id: row.id, name: row.name, emoji: row.emoji, kind: row.kind, goal: row.goal, status: row.status, summary: row.brief.summary.slice(0, 200), lastActiveAt: row.lastActiveAt.getTime() }));
}

/** The turn block's data: this chat's workspace (lite) and the user's recent unassigned chats. */
export async function contextForSession(ctx: Ctx, userId: string, sessionId: string) {
  const [link] = await ctx.db.select().from(workspaceSessions).where(and(eq(workspaceSessions.userId, userId), eq(workspaceSessions.sessionId, sessionId)));
  let workspace: (WorkspaceSummary & { brief: WorkspaceBriefJson; briefVersion: number; todos: WorkspaceTodo[]; log: WorkspaceLogEntry[]; current: WorkspaceLogEntry | null }) | null = null;
  if (link) {
    const r = await getRow(ctx, userId, link.workspaceId);
    const [summary, todosOut, log, cur] = await Promise.all([
      getSummary(ctx, userId, r.id), workspaceTodos(ctx, userId, r.todoListId, 12, 0), workspaceLogEntries(ctx, userId, r.id, 5, sessionId),
      ctx.db.select().from(workspaceLog).where(and(eq(workspaceLog.workspaceId, r.id), eq(workspaceLog.sessionId, sessionId))),
    ]);
    workspace = { ...summary, brief: r.brief, briefVersion: r.briefVersion, todos: todosOut, log, current: cur[0] ? logDto(cur[0], null) : null };
  }
  // A chat in a project is filed: the instance never runs the workspace router for it (no suggestion is computed).
  const inProject = !link && await chatIsFiled(ctx, userId, sessionId);
  if (inProject) return { workspace, inProject, recentUnassigned: [] };
  const since = new Date(ctx.clock.now() - SUGGESTION_DAYS * 86400_000);
  const recent = await ctx.db.select({ sessionId: chatSessions.id, title: chatSessions.title, lastActive: chatSessions.lastActive }).from(chatSessions)
    .where(and(eq(chatSessions.userId, userId), sql`${chatSessions.id} <> ${sessionId}`, notInternalSession, gte(chatSessions.lastActive, since),
      sessionWorkspaceFilter("none", chatSessions.userId, chatSessions.id)))
    .orderBy(desc(chatSessions.lastActive)).limit(8);
  return { workspace, inProject: false, recentUnassigned: recent.map((r) => ({ sessionId: r.sessionId, title: r.title, lastActive: r.lastActive.getTime() })) };
}

// ───────────── live counts ─────────────

let wired = false;
/** A todo change on a workspace's list re-sends that workspace (its open-todo count). Runtime, once. */
export function wireWorkspaces() {
  if (wired) return;
  wired = true;
  todoSvc.onTodoEvent(async (ctx, userId, e) => {
    const ws = await ctx.db.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.userId, userId), eq(workspaces.todoListId, e.todo.listId)));
    for (const w of ws) await emitUpdated(ctx, userId, w.id);
  });
}

