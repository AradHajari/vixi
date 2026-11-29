// Todo provider adapters (TIME.md §4): Todoist REST v2, Google Tasks, Microsoft To Do. Pure HTTP over ctx.fetch with
// the user's OAuth access token; sync.ts does the two-way bookkeeping.
import type { Ctx } from "../../context";

export interface RemoteList { id: string; name: string; isDefault: boolean; color?: string | null }
export interface RemoteTask {
  id: string; title: string; notes: string | null; done: boolean; dueDate: string | null; dueAt: string | null; priority: 0 | 1 | 2 | 3;
  parentId: string | null; etag: string | null; deleted?: boolean; updatedAt?: string | null;
}
export interface LocalTask { title: string; notes: string | null; done: boolean; dueDate: string | null; dueAt: string | null; priority: number; providerTaskId: string | null; etag: string | null }
export interface Pull { tasks: RemoteTask[]; cursor: string | null; full: boolean }

export interface TodoAdapter {
  connection: "todoist" | "google" | "microsoft";
  lists(ctx: Ctx, tok: string): Promise<RemoteList[]>;
  pull(ctx: Ctx, tok: string, listId: string, cursor: string | null): Promise<Pull>;
  create(ctx: Ctx, tok: string, listId: string, t: LocalTask): Promise<{ id: string; etag: string | null }>;
  update(ctx: Ctx, tok: string, listId: string, t: LocalTask & { providerTaskId: string }): Promise<{ etag: string | null }>;
  remove(ctx: Ctx, tok: string, listId: string, providerTaskId: string): Promise<void>;
}

export class ProviderError extends Error { constructor(public status: number, m: string) { super(m); } }

async function call(ctx: Ctx, tok: string, method: string, url: string, body?: unknown, extra: Record<string, string> = {}): Promise<unknown> {
  const r = await ctx.fetch(url, { method, headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
  if (r.status === 204) return null;
  if (!r.ok) throw new ProviderError(r.status, `${method} ${new URL(url).pathname} ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

const dateOf = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);

// ───────────── Todoist (REST v2; priority 4 = urgent) ─────────────

const TD = "https://api.todoist.com/rest/v2";
type TdTask = { id: string; content: string; description?: string; is_completed?: boolean; priority?: number; parent_id?: string | null; due?: { date?: string; datetime?: string | null } | null; created_at?: string };
const tdTask = (t: TdTask): RemoteTask => ({
  id: t.id, title: t.content, notes: t.description || null, done: !!t.is_completed, dueDate: t.due?.date ? t.due.date.slice(0, 10) : null, dueAt: t.due?.datetime ?? null,
  priority: Math.max(0, Math.min(3, (t.priority ?? 1) - 1)) as RemoteTask["priority"], parentId: t.parent_id ?? null, etag: null,
});
const tdBody = (t: LocalTask, listId?: string) => ({
  content: t.title, description: t.notes ?? "", priority: Math.max(1, Math.min(4, (t.priority ?? 0) + 1)), ...(listId ? { project_id: listId } : {}),
  ...(t.dueAt ? { due_datetime: t.dueAt } : t.dueDate ? { due_date: t.dueDate } : { due_string: "no date" }),
});
export const todoist: TodoAdapter = {
  connection: "todoist",
  async lists(ctx, tok) {
    const ps = (await call(ctx, tok, "GET", `${TD}/projects`)) as Array<{ id: string; name: string; is_inbox_project?: boolean; color?: string }>;
    return ps.map((p) => ({ id: p.id, name: p.name, isDefault: !!p.is_inbox_project }));
  },
  async pull(ctx, tok, listId) {
    const ts = (await call(ctx, tok, "GET", `${TD}/tasks?project_id=${encodeURIComponent(listId)}`)) as TdTask[];
    return { tasks: ts.map(tdTask), cursor: null, full: true }; // REST v2 lists open tasks only: missing = completed or deleted
  },
  async create(ctx, tok, listId, t) {
    const r = (await call(ctx, tok, "POST", `${TD}/tasks`, tdBody(t, listId))) as TdTask;
    if (t.done) await call(ctx, tok, "POST", `${TD}/tasks/${r.id}/close`);
    return { id: r.id, etag: null };
  },
  async update(ctx, tok, _listId, t) {
    await call(ctx, tok, "POST", `${TD}/tasks/${t.providerTaskId}`, tdBody(t));
    await call(ctx, tok, "POST", `${TD}/tasks/${t.providerTaskId}/${t.done ? "close" : "reopen"}`).catch(() => null);
    return { etag: null };
  },
  async remove(ctx, tok, _listId, id) { await call(ctx, tok, "DELETE", `${TD}/tasks/${id}`).catch((e) => { if ((e as ProviderError).status !== 404) throw e; }); },
};

// ───────────── Google Tasks ─────────────

const GT = "https://tasks.googleapis.com/tasks/v1";
type GtTask = { id: string; title?: string; notes?: string; status?: string; due?: string; parent?: string; etag?: string; deleted?: boolean; hidden?: boolean; updated?: string };
const gtTask = (t: GtTask): RemoteTask => ({ id: t.id, title: t.title ?? "", notes: t.notes ?? null, done: t.status === "completed", dueDate: dateOf(t.due), dueAt: null, priority: 0, parentId: t.parent ?? null, etag: t.etag ?? null, deleted: !!t.deleted, updatedAt: t.updated ?? null });
const gtBody = (t: LocalTask) => ({ title: t.title, notes: t.notes ?? "", status: t.done ? "completed" : "needsAction", due: t.dueDate ? `${t.dueDate}T00:00:00.000Z` : t.dueAt ? `${t.dueAt.slice(0, 10)}T00:00:00.000Z` : null });
export const googleTasks: TodoAdapter = {
  connection: "google",
  async lists(ctx, tok) {
    const r = (await call(ctx, tok, "GET", `${GT}/users/@me/lists?maxResults=100`)) as { items?: Array<{ id: string; title: string }> };
    return (r.items ?? []).map((l, i) => ({ id: l.id, name: l.title, isDefault: i === 0 }));
  },
  async pull(ctx, tok, listId, cursor) {
    const tasks: RemoteTask[] = [];
    let page: string | undefined;
    const started = new Date().toISOString();
    for (let i = 0; i < 20; i++) {
      const q = new URLSearchParams({ maxResults: "100", showCompleted: "true", showHidden: "true", ...(cursor ? { updatedMin: cursor, showDeleted: "true" } : {}), ...(page ? { pageToken: page } : {}) });
      const r = (await call(ctx, tok, "GET", `${GT}/lists/${encodeURIComponent(listId)}/tasks?${q}`)) as { items?: GtTask[]; nextPageToken?: string };
      tasks.push(...(r.items ?? []).map(gtTask));
      if (!r.nextPageToken) break;
      page = r.nextPageToken;
    }
    return { tasks, cursor: started, full: !cursor };
  },
  async create(ctx, tok, listId, t) { const r = (await call(ctx, tok, "POST", `${GT}/lists/${encodeURIComponent(listId)}/tasks`, gtBody(t))) as GtTask; return { id: r.id, etag: r.etag ?? null }; },
  async update(ctx, tok, listId, t) {
    const r = (await call(ctx, tok, "PATCH", `${GT}/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(t.providerTaskId)}`, gtBody(t), t.etag ? { "if-match": t.etag } : {})) as GtTask;
    return { etag: r?.etag ?? null };
  },
  async remove(ctx, tok, listId, id) { await call(ctx, tok, "DELETE", `${GT}/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(id)}`).catch((e) => { if ((e as ProviderError).status !== 404) throw e; }); },
};

// ───────────── Microsoft To Do (Graph, delta) ─────────────

const MS = "https://graph.microsoft.com/v1.0/me/todo";
type MsTask = { id: string; title?: string; body?: { content?: string }; status?: string; importance?: string; dueDateTime?: { dateTime?: string; timeZone?: string } | null; "@odata.etag"?: string; "@removed"?: unknown; lastModifiedDateTime?: string };
const msTask = (t: MsTask): RemoteTask => ({
  id: t.id, title: t.title ?? "", notes: t.body?.content || null, done: t.status === "completed", dueDate: dateOf(t.dueDateTime?.dateTime), dueAt: null,
  priority: t.importance === "high" ? 3 : t.importance === "low" ? 0 : 1, parentId: null, etag: t["@odata.etag"] ?? null, deleted: !!t["@removed"], updatedAt: t.lastModifiedDateTime ?? null,
});
const msBody = (t: LocalTask) => ({
  title: t.title, body: { content: t.notes ?? "", contentType: "text" }, status: t.done ? "completed" : "notStarted",
  importance: t.priority >= 3 ? "high" : t.priority <= 0 ? "low" : "normal",
  dueDateTime: t.dueDate || t.dueAt ? { dateTime: `${(t.dueDate ?? t.dueAt!.slice(0, 10))}T00:00:00.0000000`, timeZone: "UTC" } : null,
});
export const msTodo: TodoAdapter = {
  connection: "microsoft",
  async lists(ctx, tok) {
    const r = (await call(ctx, tok, "GET", `${MS}/lists`)) as { value?: Array<{ id: string; displayName: string; wellknownListName?: string }> };
    return (r.value ?? []).map((l) => ({ id: l.id, name: l.displayName, isDefault: l.wellknownListName === "defaultList" }));
  },
  async pull(ctx, tok, listId, cursor) {
    let url = cursor ?? `${MS}/lists/${encodeURIComponent(listId)}/tasks/delta`;
    const tasks: RemoteTask[] = [];
    for (let i = 0; i < 20; i++) {
      let r: { value?: MsTask[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };
      try { r = (await call(ctx, tok, "GET", url)) as typeof r; }
      catch (e) { if ((e as ProviderError).status === 410 && cursor) return msTodo.pull(ctx, tok, listId, null); throw e; }
      tasks.push(...(r.value ?? []).map(msTask));
      if (r["@odata.nextLink"]) { url = r["@odata.nextLink"]; continue; }
      return { tasks, cursor: r["@odata.deltaLink"] ?? null, full: !cursor };
    }
    return { tasks, cursor: url, full: false };
  },
  async create(ctx, tok, listId, t) { const r = (await call(ctx, tok, "POST", `${MS}/lists/${encodeURIComponent(listId)}/tasks`, msBody(t))) as MsTask; return { id: r.id, etag: r["@odata.etag"] ?? null }; },
  async update(ctx, tok, listId, t) {
    const r = (await call(ctx, tok, "PATCH", `${MS}/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(t.providerTaskId)}`, msBody(t), t.etag ? { "if-match": t.etag } : {})) as MsTask;
    return { etag: r?.["@odata.etag"] ?? null };
  },
  async remove(ctx, tok, listId, id) { await call(ctx, tok, "DELETE", `${MS}/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(id)}`).catch((e) => { if ((e as ProviderError).status !== 404) throw e; }); },
};

export const ADAPTERS = { todoist, google_tasks: googleTasks, ms_todo: msTodo } as const;
export type SyncedProvider = keyof typeof ADAPTERS;
