// TodoService (TIME.md §4): Vixi lists + provider-synced lists, views, fractional ordering, recurrence, rollover,
// time-blocking and plan-day. Every mutation: DB → `changes` row (undo) → `todo.changed` → ConditionRouter (`todo`
// triggers) → provider push (two-way lists).
import type { PlanDayProposal, TodoDto, TodoInput, TodoListDto, TodoPatch } from "@hermes/protocol";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import type { Ctx } from "../../context";
import { changes, todoLists, todos } from "../../db/schema";
import { invalid, notFound } from "../../lib/errors";
import { isUuid } from "../../lib/validate";
import { rruleBetween } from "../automations/schedule";
import { addDays, hm, localDate, parseYmd, startOfLocalDay, zonedToUtc } from "../automations/tz";
import { userTime } from "../automations/user-time";
import { type Actor, createEvent, findTime } from "./calendar-port";
import { keyBetween } from "./sortkey";

/** Sort keys compare bytewise (collation "C"), like JS `<` in sortkey.ts; the DB default collation would interleave cases. */
const SK = sql`${todos.sortKey} collate "C"`;

export type TodoRow = typeof todos.$inferSelect;
export type TodoListRow = typeof todoLists.$inferSelect;
export type { Actor };

const now = (ctx: Pick<Ctx, "clock">) => new Date(ctx.clock.now());

// ───────────── hooks (router + provider sync register here; avoids import cycles) ─────────────

export type TodoEvent = { kind: "added" | "completed" | "updated" | "deleted"; todo: TodoDto; causedBy?: string | null };
type TodoListener = (ctx: Ctx, userId: string, e: TodoEvent) => Promise<void>;
const listeners: TodoListener[] = [];
export function onTodoEvent(l: TodoListener) { listeners.push(l); return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); }; }
async function emit(ctx: Ctx, userId: string, e: TodoEvent) {
  for (const l of listeners) await l(ctx, userId, e).catch((err) => ctx.log.warn({ err: String(err) }, "todo listener failed"));
}

/** Provider write-through for synced lists (providers/sync.ts registers it). */
export type ProviderPush = (ctx: Ctx, list: TodoListRow, op: "create" | "update" | "delete", row: TodoRow) => Promise<Partial<TodoRow> | null>;
let providerPush: ProviderPush | null = null;
export function setProviderPush(p: ProviderPush | null) { providerPush = p; }

// ───────────── DTOs ─────────────

export const listDto = (l: TodoListRow): TodoListDto => ({ id: l.id, name: l.name, color: l.color, provider: l.provider, isDefault: l.isDefault, visible: l.visible, syncState: l.syncState });

const dstr = (d: string | Date | null) => (d === null ? null : typeof d === "string" ? d : d.toISOString().slice(0, 10));
export function todoDto(t: TodoRow, provider: TodoListRow["provider"] = "vixi"): TodoDto {
  const rs = t.runStatus as TodoDto["runStatus"];
  return {
    id: t.id, listId: t.listId, title: t.title, notes: t.notes, dueDate: dstr(t.dueDate), dueAt: t.dueAt?.toISOString() ?? null, plannedFor: dstr(t.plannedFor),
    scheduledEventId: t.scheduledEventId, priority: Math.max(0, Math.min(3, t.priority)) as TodoDto["priority"], doneAt: t.doneAt?.toISOString() ?? null,
    sortKey: t.sortKey, parentId: t.parentId, recurrence: t.recurrence, assignee: t.assignee, sessionId: t.sessionId, automationId: t.automationId,
    runStatus: rs ?? null, createdBy: t.createdBy, carriedOver: t.carriedOver, syncState: t.syncState, provider, updatedAt: t.updatedAt.toISOString(),
  };
}

async function providersOf(ctx: Ctx, rows: TodoRow[]): Promise<Map<string, TodoListRow>> {
  const ids = [...new Set(rows.map((r) => r.listId))];
  if (!ids.length) return new Map();
  const ls = await ctx.db.select().from(todoLists).where(inArray(todoLists.id, ids));
  return new Map(ls.map((l) => [l.id, l]));
}
export async function dtos(ctx: Ctx, rows: TodoRow[]): Promise<TodoDto[]> {
  const m = await providersOf(ctx, rows);
  return rows.map((r) => todoDto(r, m.get(r.listId)?.provider ?? "vixi"));
}

// ───────────── lists ─────────────

export async function ensureDefaultList(ctx: Ctx, userId: string): Promise<TodoListRow> {
  const [d] = await ctx.db.select().from(todoLists).where(and(eq(todoLists.userId, userId), eq(todoLists.isDefault, true), isNull(todoLists.deletedAt))).limit(1);
  if (d) return d;
  const [any] = await ctx.db.select().from(todoLists).where(and(eq(todoLists.userId, userId), isNull(todoLists.deletedAt))).orderBy(asc(todoLists.createdAt)).limit(1);
  if (any) { const [u] = await ctx.db.update(todoLists).set({ isDefault: true }).where(eq(todoLists.id, any.id)).returning(); return u!; }
  const [row] = await ctx.db.insert(todoLists).values({ userId, name: "My todos", provider: "vixi", isDefault: true, sortKey: keyBetween(null, null) }).returning();
  return row!;
}

export async function listLists(ctx: Ctx, userId: string): Promise<TodoListDto[]> {
  await ensureDefaultList(ctx, userId);
  const rows = await ctx.db.select().from(todoLists).where(and(eq(todoLists.userId, userId), isNull(todoLists.deletedAt))).orderBy(sql`${todoLists.sortKey} collate "C" asc`, asc(todoLists.createdAt));
  return rows.map(listDto);
}

async function getList(ctx: Ctx, userId: string, id: string): Promise<TodoListRow> {
  if (!isUuid(id)) throw notFound("No such list");
  const [l] = await ctx.db.select().from(todoLists).where(and(eq(todoLists.id, id), eq(todoLists.userId, userId), isNull(todoLists.deletedAt)));
  if (!l) throw notFound("No such list");
  return l;
}

export async function createList(ctx: Ctx, userId: string, b: { name: string; color?: string | null; isDefault?: boolean; visible?: boolean }): Promise<TodoListDto> {
  const [last] = await ctx.db.select({ k: todoLists.sortKey }).from(todoLists).where(eq(todoLists.userId, userId)).orderBy(sql`${todoLists.sortKey} collate "C" desc`).limit(1);
  if (b.isDefault) await ctx.db.update(todoLists).set({ isDefault: false }).where(eq(todoLists.userId, userId));
  const [row] = await ctx.db.insert(todoLists).values({ userId, name: b.name, color: b.color ?? null, isDefault: !!b.isDefault, visible: b.visible ?? true, sortKey: keyBetween(last?.k ?? null, null) }).returning();
  await ctx.events.event(userId, "todo.changed", { ids: [], lists: [row!.id] });
  return listDto(row!);
}

export async function patchList(ctx: Ctx, userId: string, id: string, b: { name?: string; color?: string | null; isDefault?: boolean; visible?: boolean }): Promise<TodoListDto> {
  await getList(ctx, userId, id);
  if (b.isDefault) await ctx.db.update(todoLists).set({ isDefault: false }).where(eq(todoLists.userId, userId));
  const [row] = await ctx.db.update(todoLists).set({
    ...(b.name !== undefined ? { name: b.name } : {}), ...(b.color !== undefined ? { color: b.color } : {}),
    ...(b.isDefault ? { isDefault: true } : {}), ...(b.visible !== undefined ? { visible: b.visible } : {}), updatedAt: now(ctx),
  }).where(eq(todoLists.id, id)).returning();
  await ctx.events.event(userId, "todo.changed", { ids: [], lists: [id] });
  return listDto(row!);
}

// ───────────── views ─────────────

export interface ViewQuery { view: "today" | "upcoming" | "all" | "done" | "list"; listId?: string; date?: string }

export async function listTodos(ctx: Ctx, userId: string, q: ViewQuery): Promise<TodoDto[]> {
  const { tz } = await userTime(ctx, userId);
  const today = q.date ?? localDate(ctx.clock.now(), tz);
  const dayStart = new Date(startOfLocalDay(today, tz));
  const dayEnd = new Date(startOfLocalDay(addDays(today, 1), tz));
  const base: SQL[] = [eq(todos.userId, userId), isNull(todos.deletedAt)];
  if (q.listId && !isUuid(q.listId)) throw notFound("No such list");
  if (q.listId) base.push(eq(todos.listId, q.listId));
  else {
    // Hidden provider lists stay out of the general views.
    const hidden = await ctx.db.select({ id: todoLists.id }).from(todoLists).where(and(eq(todoLists.userId, userId), eq(todoLists.visible, false)));
    if (hidden.length) base.push(sql`${todos.listId} not in (${sql.join(hidden.map((h) => sql`${h.id}`), sql`, `)})`);
  }
  let where: SQL;
  let order: SQL[] = [sql`${SK} asc`, asc(todos.createdAt)];
  switch (q.view) {
    case "today":
      where = and(...base, or(
        and(isNull(todos.doneAt), or(lte(todos.plannedFor, today), lte(todos.dueDate, today), lt(todos.dueAt, dayEnd))),
        and(eq(todos.assignee, "vixi"), inArray(todos.runStatus, ["running", "needs_input"])),
        and(isNotNull(todos.doneAt), gte(todos.doneAt, dayStart), lt(todos.doneAt, dayEnd)),
      ))!;
      break;
    case "upcoming":
      where = and(...base, isNull(todos.doneAt), or(sql`${todos.plannedFor} > ${today}`, sql`${todos.dueDate} > ${today}`, gte(todos.dueAt, dayEnd)))!;
      order = [sql`coalesce(${todos.plannedFor}, ${todos.dueDate}, (${todos.dueAt} at time zone ${tz})::date) asc`, sql`${SK} asc`];
      break;
    case "done":
      where = and(...base, isNotNull(todos.doneAt))!;
      order = [desc(todos.doneAt)];
      break;
    case "all": case "list": default:
      where = and(...base, isNull(todos.doneAt))!;
  }
  const rows = await ctx.db.select().from(todos).where(where).orderBy(...order).limit(q.view === "done" ? 200 : 1000);
  return dtos(ctx, rows);
}

export async function getTodo(ctx: Ctx, userId: string, id: string): Promise<TodoRow> {
  if (!isUuid(id)) throw notFound("No such todo");
  const [t] = await ctx.db.select().from(todos).where(and(eq(todos.id, id), eq(todos.userId, userId), isNull(todos.deletedAt)));
  if (!t) throw notFound("No such todo");
  return t;
}

// ───────────── change log ─────────────

async function logChange(ctx: Ctx, userId: string, a: Actor, op: string, id: string, before: TodoDto | null, after: TodoDto | null, summary: string): Promise<string> {
  const [c] = await ctx.db.insert(changes).values({
    userId, entity: "todo", entityId: id, op, actor: a.actor, sessionId: a.sessionId ?? null, summary: summary.slice(0, 300),
    before: before as unknown as Record<string, unknown> | null, after: after as unknown as Record<string, unknown> | null,
  }).returning({ id: changes.id });
  return c!.id;
}

async function publish(ctx: Ctx, userId: string, ids: string[], a: Actor, changeId?: string) {
  await ctx.events.event(userId, "todo.changed", { ids, actor: a.actor, ...(changeId ? { changeId } : {}) });
}

async function pushProvider(ctx: Ctx, row: TodoRow, op: "create" | "update" | "delete"): Promise<TodoRow> {
  if (!providerPush) return row;
  const [l] = await ctx.db.select().from(todoLists).where(eq(todoLists.id, row.listId));
  if (!l || l.provider === "vixi") return row;
  try {
    const patch = await providerPush(ctx, l, op, row);
    if (patch && op !== "delete") { const [u] = await ctx.db.update(todos).set({ ...patch, syncState: "synced" }).where(eq(todos.id, row.id)).returning(); return u ?? row; }
    return row;
  } catch (err) {
    ctx.log.warn({ err: String(err), todoId: row.id, provider: l.provider }, "todo provider push failed");
    const [u] = await ctx.db.update(todos).set({ syncState: "pending" }).where(eq(todos.id, row.id)).returning();
    return u ?? row;
  }
}

// ───────────── mutations ─────────────

async function lastKey(ctx: Ctx, listId: string): Promise<string | null> {
  const [r] = await ctx.db.select({ k: todos.sortKey }).from(todos).where(and(eq(todos.listId, listId), isNull(todos.deletedAt))).orderBy(sql`${SK} desc`).limit(1);
  return r?.k ?? null;
}

export interface CreateOpts extends Actor { automationId?: string | null; causedBy?: string | null; sourceSessionId?: string | null; skipProvider?: boolean; fields?: Partial<typeof todos.$inferInsert> }

export async function createTodo(ctx: Ctx, userId: string, b: TodoInput, a: CreateOpts): Promise<TodoDto> {
  const list = b.listId ? await getList(ctx, userId, b.listId) : await ensureDefaultList(ctx, userId);
  if (b.parentId) await getTodo(ctx, userId, b.parentId);
  const [row] = await ctx.db.insert(todos).values({
    userId, listId: list.id, title: b.title, notes: b.notes ?? null, dueDate: b.dueDate ?? null, dueAt: b.dueAt ? new Date(b.dueAt) : null,
    plannedFor: b.plannedFor ?? null, priority: b.priority ?? 0, parentId: b.parentId ?? null, recurrence: b.recurrence ?? null,
    assignee: b.assignee ?? "me", sessionId: b.sessionId ?? null, runStatus: b.assignee === "vixi" && b.sessionId ? "running" : null,
    automationId: a.automationId ?? null, sourceSessionId: a.sourceSessionId ?? a.sessionId ?? null, memberId: a.memberId ?? null,
    createdBy: a.actor === "user" ? "user" : "agent", sortKey: keyBetween(await lastKey(ctx, list.id), null), ...a.fields,
  }).returning();
  const stored = a.skipProvider ? row! : await pushProvider(ctx, row!, "create");
  const dto = todoDto(stored, list.provider);
  const changeId = await logChange(ctx, userId, a, "create", stored.id, null, dto, `Added “${b.title}”`);
  await publish(ctx, userId, [stored.id], a, changeId);
  await emit(ctx, userId, { kind: "added", todo: dto, causedBy: a.causedBy });
  return changeId ? { ...dto, changeId } : dto;
}

/** A todo may not become its own parent or sit under one of its own subtasks (a cycle would hide the whole branch). */
async function assertParentOk(ctx: Ctx, userId: string, id: string, parentId: string): Promise<void> {
  if (parentId === id) throw invalid("A todo can't be its own subtask");
  let cur: TodoRow | undefined = await getTodo(ctx, userId, parentId); // 404 for an unknown parent
  for (let depth = 0; cur?.parentId && depth < 100; depth++) {
    if (cur.parentId === id) throw invalid("A todo can't be moved under its own subtask");
    [cur] = await ctx.db.select().from(todos).where(and(eq(todos.id, cur.parentId), eq(todos.userId, userId)));
  }
}

/** Ids of every live descendant of `id` (children, grandchildren, ...). Cycle-safe. */
async function descendantIds(ctx: Ctx, userId: string, id: string, onlyDeletedAt?: Date): Promise<string[]> {
  const seen = new Set<string>([id]);
  let frontier = [id];
  while (frontier.length && seen.size < 5000) {
    const rows = await ctx.db.select({ id: todos.id }).from(todos).where(and(eq(todos.userId, userId), inArray(todos.parentId, frontier), onlyDeletedAt ? eq(todos.deletedAt, onlyDeletedAt) : isNull(todos.deletedAt)));
    frontier = rows.map((r) => r.id).filter((x) => !seen.has(x));
    for (const x of frontier) seen.add(x);
  }
  seen.delete(id);
  return [...seen];
}

/** Next date of a recurring todo after `from` (date-only rrule on UTC midnight). */
export function nextRecurrence(rule: string, from: string): string | null {
  const p = parseYmd(from);
  const start = Date.UTC(p.y, p.mo - 1, p.d);
  const [n] = rruleBetween(rule, start, "UTC", start, Infinity, 1);
  return n === undefined ? null : new Date(n).toISOString().slice(0, 10);
}

export async function updateTodo(ctx: Ctx, userId: string, id: string, b: TodoPatch, a: CreateOpts): Promise<TodoDto> {
  const before = await getTodo(ctx, userId, id);
  const list = b.listId && b.listId !== before.listId ? await getList(ctx, userId, b.listId) : (await ctx.db.select().from(todoLists).where(eq(todoLists.id, before.listId)))[0];
  if (!list || list.userId !== userId) throw notFound("No such list");
  if (b.parentId) await assertParentOk(ctx, userId, id, b.parentId);
  const set: Partial<typeof todos.$inferInsert> = { updatedAt: now(ctx) };
  if (b.title !== undefined) set.title = b.title;
  if (b.notes !== undefined) set.notes = b.notes;
  if (b.listId !== undefined && b.listId !== before.listId) { set.listId = b.listId; set.sortKey = keyBetween(await lastKey(ctx, b.listId), null); }
  if (b.dueDate !== undefined) set.dueDate = b.dueDate;
  if (b.dueAt !== undefined) set.dueAt = b.dueAt ? new Date(b.dueAt) : null;
  if (b.plannedFor !== undefined) { set.plannedFor = b.plannedFor; set.carriedOver = false; }
  if (b.priority !== undefined) set.priority = b.priority;
  if (b.parentId !== undefined) set.parentId = b.parentId;
  if (b.recurrence !== undefined) set.recurrence = b.recurrence;
  if (b.assignee !== undefined) set.assignee = b.assignee;
  if (b.sessionId !== undefined) set.sessionId = b.sessionId;
  if (b.sortKey !== undefined) set.sortKey = b.sortKey;
  const completing = b.done === true && !before.doneAt;
  if (b.done === true && !before.doneAt) set.doneAt = now(ctx);
  if (b.done === false) set.doneAt = null;
  if (completing && before.assignee === "vixi" && before.runStatus) set.runStatus = "done";
  // Completing claims the row atomically (done_at still null): of several simultaneous completes only one proceeds, so the
  // next instance of a recurring todo is made once.
  const [row] = await ctx.db.update(todos).set(set).where(completing ? and(eq(todos.id, id), isNull(todos.doneAt)) : eq(todos.id, id)).returning();
  if (!row) return (await dtos(ctx, [await getTodo(ctx, userId, id)]))[0]!;
  const stored = a.skipProvider ? row! : await pushProvider(ctx, row!, "update");
  const dto = todoDto(stored, list.provider);
  const changeId = await logChange(ctx, userId, a, completing ? "complete" : "update", id, todoDto(before, list.provider), dto, completing ? `Completed “${stored.title}”` : `Edited “${stored.title}”`);
  const ids = [id];
  // Recurring: completing creates the next instance (same list, next due/planned date).
  if (completing && stored.recurrence) {
    const anchor = dstr(stored.dueDate) ?? dstr(stored.plannedFor) ?? localDate(ctx.clock.now(), (await userTime(ctx, userId)).tz);
    const next = nextRecurrence(stored.recurrence, anchor);
    // Complete, reopen, complete again must not stack a second copy: skip when an open twin for that date already exists.
    const [twin] = next ? await ctx.db.select({ id: todos.id }).from(todos).where(and(
      eq(todos.userId, userId), eq(todos.listId, stored.listId), eq(todos.title, stored.title), eq(todos.recurrence, stored.recurrence), isNull(todos.doneAt), isNull(todos.deletedAt),
      stored.parentId ? eq(todos.parentId, stored.parentId) : isNull(todos.parentId),
      stored.dueDate ? eq(todos.dueDate, next!) : stored.plannedFor ? eq(todos.plannedFor, next!) : and(isNull(todos.dueDate), isNull(todos.plannedFor)),
    )).limit(1) : [];
    if (next && !twin) {
      const shift = (d: string | null) => (d ? next : null);
      const deltaMs = Date.UTC(parseYmd(next).y, parseYmd(next).mo - 1, parseYmd(next).d) - Date.UTC(parseYmd(anchor).y, parseYmd(anchor).mo - 1, parseYmd(anchor).d);
      const nd = await createTodo(ctx, userId, {
        title: stored.title, notes: stored.notes, listId: stored.listId, dueDate: shift(dstr(stored.dueDate)), plannedFor: shift(dstr(stored.plannedFor)),
        dueAt: stored.dueAt ? new Date(stored.dueAt.getTime() + deltaMs).toISOString() : null, priority: stored.priority as 0 | 1 | 2 | 3,
        recurrence: stored.recurrence, parentId: stored.parentId,
      }, { ...a, fields: { createdBy: stored.createdBy } });
      ids.push(nd.id);
    }
  }
  await publish(ctx, userId, ids, a, changeId);
  await emit(ctx, userId, { kind: completing ? "completed" : "updated", todo: dto, causedBy: a.causedBy });
  return changeId ? { ...dto, changeId } : dto;
}

export async function deleteTodo(ctx: Ctx, userId: string, id: string, a: CreateOpts): Promise<string | null> {
  const before = await getTodo(ctx, userId, id);
  const at = now(ctx); // one instant for the whole branch: undo restores exactly the todos deleted with it
  const [row] = await ctx.db.update(todos).set({ deletedAt: at, updatedAt: at }).where(eq(todos.id, id)).returning();
  // Subtasks of every depth go with their parent.
  const subs = await descendantIds(ctx, userId, id);
  if (subs.length) await ctx.db.update(todos).set({ deletedAt: at }).where(and(inArray(todos.id, subs), isNull(todos.deletedAt)));
  if (!a.skipProvider) await pushProvider(ctx, row!, "delete");
  const dto = (await dtos(ctx, [before]))[0]!;
  const changeId = await logChange(ctx, userId, a, "delete", id, dto, null, `Deleted “${before.title}”`);
  await publish(ctx, userId, [id], a, changeId);
  await emit(ctx, userId, { kind: "deleted", todo: dto, causedBy: a.causedBy });
  return changeId ?? null;
}

/** Undo of a todo change (lane A's changes service calls this through registerUndo). */
export async function undoTodoChange(ctx: Ctx, userId: string, c: { op: string; entityId: string; before: Record<string, unknown> | null }): Promise<void> {
  const a: CreateOpts = { actor: "user" };
  if (c.op === "create") { await deleteTodo(ctx, userId, c.entityId, a).catch(() => undefined); return; }
  const b = c.before as unknown as TodoDto | null;
  if (!b) return;
  if (c.op === "delete") {
    const [gone] = await ctx.db.select({ at: todos.deletedAt }).from(todos).where(and(eq(todos.id, c.entityId), eq(todos.userId, userId)));
    const subs = gone?.at ? await descendantIds(ctx, userId, c.entityId, gone.at) : [];
    await ctx.db.update(todos).set({ deletedAt: null, updatedAt: now(ctx) }).where(and(eq(todos.id, c.entityId), eq(todos.userId, userId)));
    if (subs.length) await ctx.db.update(todos).set({ deletedAt: null }).where(and(inArray(todos.id, subs), eq(todos.userId, userId)));
    await publish(ctx, userId, [c.entityId], a);
    return;
  }
  await ctx.db.update(todos).set({
    title: b.title, notes: b.notes, listId: b.listId, dueDate: b.dueDate, dueAt: b.dueAt ? new Date(b.dueAt) : null, plannedFor: b.plannedFor,
    priority: b.priority, doneAt: b.doneAt ? new Date(b.doneAt) : null, sortKey: b.sortKey, recurrence: b.recurrence, assignee: b.assignee, carriedOver: b.carriedOver, updatedAt: now(ctx),
  }).where(and(eq(todos.id, c.entityId), eq(todos.userId, userId)));
  await publish(ctx, userId, [c.entityId], a);
}

/** Moves `id` between `after` (the item above it) and `before` (the item below it), within the target's list. */
export async function reorderTodo(ctx: Ctx, userId: string, b: { id: string; before?: string | null; after?: string | null }, a: Actor): Promise<TodoDto> {
  const t = await getTodo(ctx, userId, b.id);
  const above = b.after ? await getTodo(ctx, userId, b.after) : null;
  const below = b.before ? await getTodo(ctx, userId, b.before) : null;
  const listId = above?.listId ?? below?.listId ?? t.listId;
  let lo = above?.sortKey ?? null, hi = below?.sortKey ?? null;
  // Only one neighbour given: the other is whatever is next to it now.
  const others = and(eq(todos.listId, listId), isNull(todos.deletedAt), ne(todos.id, t.id));
  if (above && !below) { const [n] = await ctx.db.select({ k: todos.sortKey }).from(todos).where(and(others, sql`${SK} > ${above.sortKey}`)).orderBy(sql`${SK} asc`).limit(1); hi = n?.k ?? null; }
  if (below && !above) { const [p] = await ctx.db.select({ k: todos.sortKey }).from(todos).where(and(others, sql`${SK} < ${below.sortKey}`)).orderBy(sql`${SK} desc`).limit(1); lo = p?.k ?? null; }
  if (!above && !below) { const [f] = await ctx.db.select({ k: todos.sortKey }).from(todos).where(others).orderBy(sql`${SK} asc`).limit(1); hi = f?.k ?? null; }
  if (lo !== null && hi !== null && lo >= hi) throw invalid("after must come before before");
  const [row] = await ctx.db.update(todos).set({ sortKey: keyBetween(lo, hi), listId, updatedAt: now(ctx) }).where(eq(todos.id, t.id)).returning();
  await publish(ctx, userId, [t.id], a);
  return (await dtos(ctx, [row!]))[0]!;
}

// ───────────── rollover ─────────────

/**
 * Carries undone `planned_for` items from earlier days onto today (user-local), per time settings todoRollover:
 * auto = move + carriedOver chip; ask/never = leave them (the Today view still shows overdue items).
 */
export async function rolloverOnce(ctx: Ctx): Promise<number> {
  const nowMs = ctx.clock.now();
  // Anyone could be past midnight somewhere: candidates have an undone planned_for before tomorrow (UTC+14 bound).
  const bound = new Date(nowMs + 14 * 3600_000).toISOString().slice(0, 10);
  const users = await ctx.db.selectDistinct({ userId: todos.userId }).from(todos)
    .where(and(isNull(todos.doneAt), isNull(todos.deletedAt), lt(todos.plannedFor, bound))).limit(5000);
  let moved = 0;
  for (const { userId } of users) {
    const { tz, settings } = await userTime(ctx, userId);
    if (settings.todoRollover !== "auto") continue;
    const today = localDate(nowMs, tz);
    const rows = await ctx.db.update(todos).set({ plannedFor: today, carriedOver: true, updatedAt: new Date(nowMs) })
      .where(and(eq(todos.userId, userId), isNull(todos.doneAt), isNull(todos.deletedAt), lt(todos.plannedFor, today))).returning({ id: todos.id });
    if (rows.length) { moved += rows.length; await ctx.events.event(userId, "todo.changed", { ids: rows.map((r) => r.id), actor: "automation" }); }
  }
  return moved;
}

// ───────────── time-blocking + plan day ─────────────

export async function timeBlock(ctx: Ctx, userId: string, id: string, b: { start: string; end?: string; durationMin?: number; calendarId?: string }, a: Actor) {
  const t = await getTodo(ctx, userId, id);
  const { settings } = await userTime(ctx, userId);
  const ev = await createEvent(ctx, userId, {
    title: t.title, start: b.start, ...(b.end ? { end: b.end } : { durationMin: b.durationMin ?? settings.defaultDurationMin }),
    ...(b.calendarId ? { calendarId: b.calendarId } : {}), notes: t.notes ?? undefined, todoId: t.id,
  }, a);
  const [row] = await ctx.db.update(todos).set({ scheduledEventId: ev.id, plannedFor: ev.start.slice(0, 10) === t.plannedFor ? t.plannedFor : t.plannedFor ?? ev.start.slice(0, 10), updatedAt: now(ctx) }).where(eq(todos.id, id)).returning();
  await publish(ctx, userId, [id], a);
  return { todo: (await dtos(ctx, [row!]))[0]!, event: ev };
}

/** Places the day's open todos (or `todoIds`) into free slots inside working hours, in priority/sort order. */
export async function planDay(ctx: Ctx, userId: string, b: { date: string; todoIds?: string[] }): Promise<PlanDayProposal> {
  const { tz, settings } = await userTime(ctx, userId);
  const rows = b.todoIds?.length
    ? await ctx.db.select().from(todos).where(and(eq(todos.userId, userId), inArray(todos.id, b.todoIds.filter(isUuid)), isNull(todos.deletedAt), isNull(todos.doneAt)))
    : await ctx.db.select().from(todos).where(and(eq(todos.userId, userId), isNull(todos.deletedAt), isNull(todos.doneAt), isNull(todos.scheduledEventId),
      or(lte(todos.plannedFor, b.date), lte(todos.dueDate, b.date)))).orderBy(desc(todos.priority), sql`${SK} asc`).limit(30);
  const p = parseYmd(b.date);
  const ws = hm(settings.workStart), we = hm(settings.workEnd);
  const from = Math.max(ctx.clock.now(), zonedToUtc({ ...p, h: Math.floor(ws / 60), mi: ws % 60 }, tz));
  const to = zonedToUtc({ ...p, h: Math.floor(we / 60), mi: we % 60 }, tz);
  const taken: Array<[number, number]> = [];
  const blocks: PlanDayProposal["blocks"] = [];
  const unplaced: string[] = [];
  const dur = settings.defaultDurationMin;
  if (from >= to) return { date: b.date, blocks, unplaced: rows.map((r) => r.id) };
  const slots = await findTime(ctx, userId, { durationMin: dur, from: new Date(from).toISOString(), to: new Date(to).toISOString(), workingHoursOnly: true, count: 10 }).catch(() => []);
  // findTime returns candidate starts; walk them and also pack consecutive blocks inside each free slot.
  const cands: number[] = [];
  for (const s of slots) { const a0 = Date.parse(s.start); const e0 = Math.max(Date.parse(s.end), a0 + dur * 60_000); for (let t = a0; t + dur * 60_000 <= e0 || t === a0; t += dur * 60_000) cands.push(t); }
  cands.sort((x, y) => x - y);
  for (const r of rows) {
    const start = cands.find((c) => !taken.some(([s, e]) => c < e && c + dur * 60_000 > s));
    if (start === undefined) { unplaced.push(r.id); continue; }
    taken.push([start, start + dur * 60_000]);
    blocks.push({ todoId: r.id, title: r.title, start: new Date(start).toISOString(), end: new Date(start + dur * 60_000).toISOString() });
  }
  return { date: b.date, blocks, unplaced };
}

/** Marks agent-owned todos linked to a session as finished (the automation/agent run reported). */
export async function settleSessionTodos(ctx: Ctx, userId: string, sessionId: string, status: "done" | "failed" | "needs_input" | "running") {
  const set: Partial<typeof todos.$inferInsert> = { runStatus: status, updatedAt: now(ctx) };
  if (status === "done") set.doneAt = now(ctx);
  const rows = await ctx.db.update(todos).set(set).where(and(eq(todos.userId, userId), eq(todos.sessionId, sessionId), eq(todos.assignee, "vixi"), isNull(todos.doneAt))).returning({ id: todos.id });
  if (rows.length) await ctx.events.event(userId, "todo.changed", { ids: rows.map((r) => r.id), actor: "agent" });
}
