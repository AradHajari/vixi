// Changes to the task list the AI proposes on its own (docs/AGENTS.md §2). Nothing changes until the person accepts one;
// accepting goes through the todo service as the person, so it is logged and can be undone.
import { TODO_SUGGESTIONS_MAX, TodoPatch, TodoSuggestBody, type TodoInput, type TodoSuggestionDto } from "@hermes/protocol";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../../context";
import { todoSuggestions, todos } from "../../db/schema";
import { notFound } from "../../lib/errors";
import { isUuid, schemaInvalid } from "../../lib/validate";
import { createTodo, deleteTodo, updateTodo } from "./index";

type Row = typeof todoSuggestions.$inferSelect;
const now = (ctx: Pick<Ctx, "clock">) => new Date(ctx.clock.now());
const dto = (s: Row): TodoSuggestionDto => ({ id: s.id, kind: s.kind, todoId: s.todoId, title: s.title, fields: s.fields ?? {}, reason: s.reason, agentId: s.agentId, sessionId: s.sessionId, createdAt: s.createdAt.toISOString() });
const changed = (ctx: Ctx, userId: string, ids: string[] = []) => ctx.events.event(userId, "todo.changed", { ids, suggestions: true });

async function openRows(ctx: Ctx, userId: string): Promise<Row[]> {
  return ctx.db.select().from(todoSuggestions).where(and(eq(todoSuggestions.userId, userId), eq(todoSuggestions.status, "open"))).orderBy(asc(todoSuggestions.createdAt)).limit(100);
}
/** Open todos among `ids` (a suggestion about a todo that is gone or already done has nothing to do). */
async function liveTodos(ctx: Ctx, userId: string, ids: string[]): Promise<Map<string, { id: string; title: string }>> {
  const ok = [...new Set(ids)].filter(isUuid);
  if (!ok.length) return new Map();
  const rows = await ctx.db.select({ id: todos.id, title: todos.title }).from(todos).where(and(eq(todos.userId, userId), inArray(todos.id, ok), isNull(todos.deletedAt), isNull(todos.doneAt)));
  return new Map(rows.map((t) => [t.id, t]));
}

/** Open suggestions, oldest first. Ones whose todo is gone or done are closed on the way. */
export async function listSuggestions(ctx: Ctx, userId: string): Promise<TodoSuggestionDto[]> {
  const rows = await openRows(ctx, userId);
  const live = await liveTodos(ctx, userId, rows.map((r) => r.todoId).filter((x): x is string => !!x));
  const stale = rows.filter((r) => r.todoId && !live.has(r.todoId));
  if (stale.length) await ctx.db.update(todoSuggestions).set({ status: "dismissed", decidedAt: now(ctx) }).where(inArray(todoSuggestions.id, stale.map((r) => r.id)));
  return rows.filter((r) => !stale.includes(r)).map(dto);
}
export async function openSuggestionCount(ctx: Ctx, userId: string): Promise<number> { return (await openRows(ctx, userId)).length; }

/** The agent proposes (todo_suggest). Duplicates of an open suggestion and ones about a missing todo are dropped; at most TODO_SUGGESTIONS_MAX stay open. */
export async function createSuggestions(ctx: Ctx, userId: string, raw: unknown, by: { sessionId?: string | null; agentId?: string | null }): Promise<{ suggestions: TodoSuggestionDto[]; dropped: number }> {
  const p = TodoSuggestBody.safeParse(raw);
  if (!p.success) throw schemaInvalid(p.error);
  const open = await openRows(ctx, userId);
  const live = await liveTodos(ctx, userId, p.data.suggestions.map((s) => s.todoId).filter((x): x is string => !!x));
  const key = (kind: string, todoId: string | null | undefined, title: string) => (todoId ? `${kind}:${todoId}` : `${kind}:${title.trim().toLowerCase()}`);
  const seen = new Set(open.map((o) => key(o.kind, o.todoId, o.title)));
  const values: Array<typeof todoSuggestions.$inferInsert> = [];
  for (const s of p.data.suggestions) {
    const target = s.todoId ? live.get(s.todoId) : undefined;
    if (s.kind !== "add" && !target) continue;
    const title = s.kind === "add" ? s.fields!.title! : target!.title;
    const k = key(s.kind, s.kind === "add" ? null : s.todoId, title);
    if (seen.has(k) || open.length + values.length >= TODO_SUGGESTIONS_MAX) continue;
    seen.add(k);
    values.push({ userId, kind: s.kind, todoId: s.kind === "add" ? null : s.todoId!, title, fields: s.kind === "add" || s.kind === "update" ? s.fields ?? {} : {}, reason: s.reason, agentId: by.agentId ?? null, sessionId: by.sessionId ?? null, createdAt: now(ctx) });
  }
  const rows = values.length ? await ctx.db.insert(todoSuggestions).values(values).returning() : [];
  if (rows.length) await changed(ctx, userId);
  return { suggestions: rows.map(dto), dropped: p.data.suggestions.length - rows.length };
}

async function take(ctx: Ctx, userId: string, id: string, status: "accepted" | "dismissed"): Promise<Row> {
  if (!isUuid(id)) throw notFound("No such suggestion");
  // Claimed atomically: two taps apply it once.
  const [s] = await ctx.db.update(todoSuggestions).set({ status, decidedAt: now(ctx) }).where(and(eq(todoSuggestions.id, id), eq(todoSuggestions.userId, userId), eq(todoSuggestions.status, "open"))).returning();
  if (!s) throw notFound("No such suggestion");
  return s;
}

export async function acceptSuggestion(ctx: Ctx, userId: string, id: string) {
  const s = await take(ctx, userId, id, "accepted");
  const a = { actor: "user" as const };
  try {
    if (s.kind === "add") {
      const todo = await createTodo(ctx, userId, { ...(s.fields ?? {}), title: s.fields?.title ?? s.title } as TodoInput, a);
      return { ok: true as const, todo, changeId: todo.changeId ?? null };
    }
    if (s.kind === "delete") return { ok: true as const, todo: null, changeId: await deleteTodo(ctx, userId, s.todoId!, a) };
    const patch = s.kind === "complete" ? { done: true } : TodoPatch.parse(s.fields ?? {});
    const todo = await updateTodo(ctx, userId, s.todoId!, patch, a);
    return { ok: true as const, todo, changeId: todo.changeId ?? null };
  } catch (err) {
    // It could not be applied (the todo is gone, a field no longer fits): it stays open only if that may change.
    await ctx.db.update(todoSuggestions).set({ status: "dismissed" }).where(eq(todoSuggestions.id, s.id));
    throw err;
  } finally { await changed(ctx, userId, s.todoId ? [s.todoId] : []); }
}
export async function dismissSuggestion(ctx: Ctx, userId: string, id: string) {
  await take(ctx, userId, id, "dismissed");
  await changed(ctx, userId);
  return { ok: true as const };
}
