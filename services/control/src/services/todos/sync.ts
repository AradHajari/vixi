// Two-way todo sync with Todoist / Google Tasks / Microsoft To Do. Pull: every 10 min for connected users, on demand
// (POST /v1/todo-lists/sync) and on a Todoist webhook. Push: every local mutation on a provider list writes through
// (setProviderPush). Conflicts: a row with local unsynced changes (sync_state pending) is pushed, otherwise the
// provider's copy wins.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { connections, todoLists, todos } from "../../db/schema";
import { hmacB64 } from "./hmac";
import { dbTokenSource } from "../workflows/gateway";
import { forbidden } from "../../lib/errors";
import { safeEqual } from "../../lib/crypto";
import { setProviderPush, type TodoListRow, type TodoRow } from "./index";
import { keyBetween } from "./sortkey";
import { ADAPTERS, type LocalTask, type RemoteTask, type SyncedProvider, type TodoAdapter } from "./providers";

const CONNECTION_OF: Record<SyncedProvider, string> = { todoist: "todoist", google_tasks: "google", ms_todo: "microsoft" };

async function tokenFor(ctx: Ctx, userId: string, provider: SyncedProvider): Promise<string | null> {
  const v = (await dbTokenSource(ctx).user(userId, CONNECTION_OF[provider])) as Record<string, string> | null;
  return v?.access_token ?? null;
}

const local = (t: TodoRow): LocalTask => ({
  title: t.title, notes: t.notes, done: !!t.doneAt, dueDate: typeof t.dueDate === "string" ? t.dueDate : null, dueAt: t.dueAt?.toISOString() ?? null,
  priority: t.priority, providerTaskId: t.providerTaskId, etag: t.etag,
});

// Write-through for local mutations.
setProviderPush(async (ctx, list, op, row) => {
  if (list.provider === "vixi" || list.provider === "caldav" || !list.providerListId) return null;
  const p = list.provider as SyncedProvider;
  const tok = await tokenFor(ctx, row.userId, p);
  if (!tok) throw new Error(`${p} not connected`);
  const ad: TodoAdapter = ADAPTERS[p];
  if (op === "delete") { if (row.providerTaskId) await ad.remove(ctx, tok, list.providerListId, row.providerTaskId); return null; }
  if (op === "create" || !row.providerTaskId) { const r = await ad.create(ctx, tok, list.providerListId, local(row)); return { providerTaskId: r.id, etag: r.etag }; }
  const r = await ad.update(ctx, tok, list.providerListId, { ...local(row), providerTaskId: row.providerTaskId });
  return { etag: r.etag };
});

/** Lists of a provider (creates rows; the provider's default list starts visible, the others hidden until picked). */
export async function syncLists(ctx: Ctx, userId: string, provider: SyncedProvider): Promise<TodoListRow[]> {
  const tok = await tokenFor(ctx, userId, provider);
  if (!tok) return [];
  const remote = await ADAPTERS[provider].lists(ctx, tok);
  for (const l of remote) {
    await ctx.db.insert(todoLists).values({ userId, name: l.name, provider, providerListId: l.id, connectionId: CONNECTION_OF[provider], visible: l.isDefault, sortKey: keyBetween(null, null) })
      .onConflictDoUpdate({ target: [todoLists.userId, todoLists.provider, todoLists.providerListId], set: { name: l.name, deletedAt: null } });
  }
  const ids = remote.map((l) => l.id);
  if (ids.length) await ctx.db.update(todoLists).set({ deletedAt: new Date(ctx.clock.now()) })
    .where(and(eq(todoLists.userId, userId), eq(todoLists.provider, provider), sql`${todoLists.providerListId} not in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`, isNull(todoLists.deletedAt)));
  return ctx.db.select().from(todoLists).where(and(eq(todoLists.userId, userId), eq(todoLists.provider, provider), isNull(todoLists.deletedAt)));
}

function applyRemote(t: RemoteTask, nowMs: number) {
  return {
    title: t.title || "(untitled)", notes: t.notes, dueDate: t.dueDate, dueAt: t.dueAt ? new Date(t.dueAt) : null, priority: t.priority,
    doneAt: t.done ? new Date(nowMs) : null, etag: t.etag, syncState: "synced" as const, updatedAt: new Date(nowMs),
  };
}

/** Pulls one list. Returns changed todo ids. */
export async function syncList(ctx: Ctx, list: TodoListRow): Promise<string[]> {
  if (list.provider === "vixi" || list.provider === "caldav" || !list.providerListId) return [];
  const p = list.provider as SyncedProvider;
  const tok = await tokenFor(ctx, list.userId, p);
  if (!tok) { await ctx.db.update(todoLists).set({ syncState: "error" }).where(eq(todoLists.id, list.id)); return []; }
  const ad = ADAPTERS[p];
  const nowMs = ctx.clock.now();
  const pulled = await ad.pull(ctx, tok, list.providerListId, list.syncCursor);
  const existing = await ctx.db.select().from(todos).where(eq(todos.listId, list.id));
  const byPid = new Map(existing.filter((t) => t.providerTaskId).map((t) => [t.providerTaskId!, t]));
  const changed: string[] = [];
  const seen = new Set<string>();
  let last = existing.reduce<string | null>((m, t) => (m === null || t.sortKey > m ? t.sortKey : m), null);
  for (const rt of pulled.tasks) {
    seen.add(rt.id);
    const cur = byPid.get(rt.id);
    if (rt.deleted) { if (cur && !cur.deletedAt) { await ctx.db.update(todos).set({ deletedAt: new Date(nowMs) }).where(eq(todos.id, cur.id)); changed.push(cur.id); } continue; }
    if (cur) {
      if (cur.syncState === "pending") { // local edits win: push them
        const r = await ad.update(ctx, tok, list.providerListId, { ...local(cur), providerTaskId: rt.id }).catch(() => null);
        if (r) await ctx.db.update(todos).set({ etag: r.etag, syncState: "synced" }).where(eq(todos.id, cur.id));
        continue;
      }
      const next = applyRemote(rt, nowMs);
      const same = cur.title === next.title && (cur.notes ?? null) === next.notes && (cur.dueDate ?? null) === next.dueDate && !!cur.doneAt === !!next.doneAt && cur.priority === next.priority && !cur.deletedAt;
      if (same) continue;
      await ctx.db.update(todos).set({ ...next, doneAt: next.doneAt && cur.doneAt ? cur.doneAt : next.doneAt, deletedAt: null }).where(eq(todos.id, cur.id));
      changed.push(cur.id);
    } else {
      last = keyBetween(last, null);
      const [row] = await ctx.db.insert(todos).values({ userId: list.userId, listId: list.id, providerTaskId: rt.id, sortKey: last, createdBy: "user", ...applyRemote(rt, nowMs) })
        .onConflictDoNothing().returning({ id: todos.id });
      if (row) changed.push(row.id);
    }
  }
  // Full listings: anything we have that the provider no longer lists is done (Todoist lists open tasks only) or gone.
  if (pulled.full) {
    for (const t of existing) {
      if (!t.providerTaskId || seen.has(t.providerTaskId) || t.deletedAt || t.syncState === "pending") continue;
      if (p === "todoist") { if (!t.doneAt) { await ctx.db.update(todos).set({ doneAt: new Date(nowMs), updatedAt: new Date(nowMs) }).where(eq(todos.id, t.id)); changed.push(t.id); } }
      else { await ctx.db.update(todos).set({ deletedAt: new Date(nowMs) }).where(eq(todos.id, t.id)); changed.push(t.id); }
    }
  }
  // Local rows never pushed (created while the provider was down).
  for (const t of existing.filter((x) => !x.providerTaskId && !x.deletedAt && x.syncState === "pending")) {
    const r = await ad.create(ctx, tok, list.providerListId, local(t)).catch(() => null);
    if (r) await ctx.db.update(todos).set({ providerTaskId: r.id, etag: r.etag, syncState: "synced" }).where(eq(todos.id, t.id));
  }
  await ctx.db.update(todoLists).set({ syncCursor: pulled.cursor, syncState: "synced", updatedAt: new Date(nowMs) }).where(eq(todoLists.id, list.id));
  if (changed.length) await ctx.events.event(list.userId, "todo.changed", { ids: changed, actor: "provider" });
  return changed;
}

/** All of one user's provider lists (on demand). */
export async function syncUser(ctx: Ctx, userId: string): Promise<{ lists: number; changed: number }> {
  const conns = await ctx.db.select({ c: connections.connectionId }).from(connections).where(and(eq(connections.userId, userId), eq(connections.state, "connected"), inArray(connections.connectionId, ["todoist", "google", "microsoft"])));
  const have = new Set(conns.map((c) => c.c));
  let lists = 0, changed = 0;
  for (const p of Object.keys(ADAPTERS) as SyncedProvider[]) {
    if (!have.has(CONNECTION_OF[p])) continue;
    // Google/Microsoft connections only sync tasks once the tasks scope tier is granted: a 403 just means "not yet".
    const ls = await syncLists(ctx, userId, p).catch((err) => { ctx.log.info({ err: String(err), userId, provider: p }, "todo lists sync skipped"); return []; });
    for (const l of ls.filter((x) => x.visible)) { lists++; changed += (await syncList(ctx, l).catch((err) => { ctx.log.warn({ err: String(err), listId: l.id }, "todo list sync failed"); return []; })).length; }
  }
  return { lists, changed };
}

/** Every 10 min: users with a visible provider list. */
export async function syncAllTodos(ctx: Ctx, limit = 200): Promise<number> {
  const rows = await ctx.db.selectDistinct({ userId: todoLists.userId }).from(todoLists)
    .where(and(inArray(todoLists.provider, ["todoist", "google_tasks", "ms_todo"]), eq(todoLists.visible, true), isNull(todoLists.deletedAt))).limit(limit);
  for (const r of rows) await syncUser(ctx, r.userId).catch(() => undefined);
  return rows.length;
}

/**
 * POST /v1/hooks/todoist (Todoist app webhook; X-Todoist-Hmac-SHA256 = base64 HMAC-SHA256(client secret, raw body)).
 * Re-pulls the affected project's list for every owner of that project.
 */
export async function handleTodoistHook(ctx: Ctx, rawBody: string, headers: Record<string, unknown>): Promise<number> {
  const secret = ctx.env.TODOIST_CLIENT_SECRET;
  if (!secret) throw forbidden("Todoist is not configured");
  const sig = String(headers["x-todoist-hmac-sha256"] ?? "");
  if (!sig || !safeEqual(sig, hmacB64(secret, rawBody))) throw forbidden("bad signature");
  let b: { event_name?: string; event_data?: { project_id?: string; id?: string } };
  try { b = JSON.parse(rawBody); } catch { return 0; }
  const pid = b.event_data?.project_id;
  if (!pid) return 0;
  const lists = await ctx.db.select().from(todoLists).where(and(eq(todoLists.provider, "todoist"), eq(todoLists.providerListId, String(pid)), isNull(todoLists.deletedAt)));
  for (const l of lists) await syncList(ctx, l).catch(() => undefined);
  await import("../automations/connection-events").then((m) => m.todoistConnectionEvent(ctx, lists.map((l) => l.userId), b, rawBody)).catch((err) => ctx.log.warn({ err: String(err) }, "todoist connection_event failed"));
  return lists.length;
}
