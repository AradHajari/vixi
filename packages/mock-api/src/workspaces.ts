// Mock of control's workspaces (docs/handoffs/workspaces-contract.md A): /v1/workspaces*, PUT /v1/sessions/:id/workspace,
// /v1/workspace-suggestions*, the `workspace` overlay on /v1/sessions rows and the four events. In memory, per user.
// Each workspace's next-up list is a real list in the time mock, so Calendar → Todos shows it too.
import type http from "node:http";
import { randomUUID } from "node:crypto";
import type {
  SessionWorkspace, WorkspaceBrief, WorkspaceBriefVersion, WorkspaceDetail, WorkspaceKind, WorkspaceLogEntry, WorkspaceStatus,
  WorkspaceSuggestion, WorkspaceSummary, WorkspaceTodo,
} from "../../client/src/index.ts";
import type { TodoDto, TodoListDto } from "../../protocol/src/index.ts";

interface Deps {
  json: (res: http.ServerResponse, status: number, body?: unknown) => void;
  err: (res: http.ServerResponse, status: number, code: string, message: string) => void;
  push: (userId: string, frame: { ch: string; kind: string; body?: unknown }) => void;
  body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  /** The time mock's todo store for the user (lists + todos). */
  todoStore: (userId: string) => { lists: TodoListDto[]; todos: Map<string, TodoDto> };
  /** Chat titles known to the mock (for log entries). */
  titleOf: (userId: string, sessionId: string) => string | null;
}

interface Ws {
  id: string; name: string; emoji: string | null; color: string | null; kind: WorkspaceKind; status: WorkspaceStatus; goal: string;
  brief: WorkspaceBrief; briefVersion: number; todoListId: string | null; pinned: boolean; archivedAt: number | null; lastActiveAt: number; createdAt: number;
  versions: WorkspaceBriefVersion[]; log: Map<string, Omit<WorkspaceLogEntry, "title">>;
}
interface Assign { workspaceId: string; addedBy: SessionWorkspace["addedBy"] }
interface Sug extends Omit<WorkspaceSuggestion, "workspace"> { workspaceId: string | null; dismissedAt: number | null }
interface UserWs { ws: Map<string, Ws>; assign: Map<string, Assign>; sugs: Map<string, Sug> }

const KINDS = ["general", "learning", "jobs", "coding", "research", "personal"];
const STATUSES = ["active", "paused", "done"];
const dedupe = (xs: unknown): string[] => {
  const seen = new Set<string>(); const out: string[] = [];
  for (const raw of Array.isArray(xs) ? xs : []) { const x = String(raw).trim().slice(0, 200); if (x && !seen.has(x.toLowerCase())) { seen.add(x.toLowerCase()); out.push(x); } }
  return out;
};
const normBrief = (b: Partial<WorkspaceBrief>): WorkspaceBrief => ({ summary: String(b.summary ?? "").slice(0, 800), done: dedupe(b.done).slice(-30), facts: dedupe(b.facts).slice(-20) });

export function createWorkspacesMock(d: Deps) {
  const users = new Map<string, UserWs>();
  const of = (uid: string) => { let u = users.get(uid); if (!u) users.set(uid, (u = { ws: new Map(), assign: new Map(), sugs: new Map() })); return u; };

  const openTodos = (uid: string, w: Ws) => !w.todoListId ? 0 : [...d.todoStore(uid).todos.values()].filter((t) => t.listId === w.todoListId && !t.doneAt).length;
  const summary = (uid: string, w: Ws): WorkspaceSummary => ({
    id: w.id, name: w.name, emoji: w.emoji, color: w.color, kind: w.kind, status: w.status, goal: w.goal, pinned: w.pinned, archived: w.archivedAt !== null,
    sessionCount: [...of(uid).assign.values()].filter((a) => a.workspaceId === w.id).length, openTodos: openTodos(uid, w),
    lastActiveAt: w.lastActiveAt, createdAt: w.createdAt, todoListId: w.todoListId,
  });
  const detail = (uid: string, w: Ws): WorkspaceDetail => {
    const ts = w.todoListId ? [...d.todoStore(uid).todos.values()].filter((t) => t.listId === w.todoListId) : [];
    const todo = (t: TodoDto): WorkspaceTodo => ({ id: t.id, title: t.title, done: !!t.doneAt, assignee: t.assignee, dueDate: t.dueDate, sessionId: t.sessionId });
    const open = ts.filter((t) => !t.doneAt).map(todo);
    const done = ts.filter((t) => t.doneAt).sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt))).slice(0, 10).map(todo);
    const log = [...w.log.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50).map((l) => ({ ...l, title: d.titleOf(uid, l.sessionId) }));
    return { ...summary(uid, w), brief: w.brief, briefVersion: w.briefVersion, todos: [...open, ...done], log };
  };
  const sessionWs = (uid: string, sid: string): SessionWorkspace | null => {
    const a = of(uid).assign.get(sid); const w = a && of(uid).ws.get(a.workspaceId);
    return w ? { id: w.id, name: w.name, emoji: w.emoji, color: w.color, addedBy: a!.addedBy } : null;
  };
  const updated = (uid: string, w: Ws) => d.push(uid, { ch: "events", kind: "workspace.updated", body: { workspace: summary(uid, w) } });
  const writeBrief = (w: Ws, brief: WorkspaceBrief, actor: "user" | "agent") => {
    w.brief = brief; w.briefVersion += 1;
    w.versions.unshift({ version: w.briefVersion, actor, sessionId: null, createdAt: Date.now(), brief });
    w.versions = w.versions.slice(0, 30);
  };
  function assign(uid: string, sid: string, workspaceId: string | null, addedBy: SessionWorkspace["addedBy"]) {
    const u = of(uid); const prev = u.assign.get(sid);
    if (workspaceId) { u.assign.set(sid, { workspaceId, addedBy }); const w = u.ws.get(workspaceId)!; w.lastActiveAt = Date.now(); }
    else u.assign.delete(sid);
    const s = u.sugs.get(sid); if (s && !s.dismissedAt) u.sugs.delete(sid);
    const sw = sessionWs(uid, sid);
    d.push(uid, { ch: "events", kind: "session.workspace", body: { sessionId: sid, workspace: sw } });
    for (const id of new Set([prev?.workspaceId, workspaceId])) { const w = id && u.ws.get(id); if (w) updated(uid, w); }
    return sw;
  }
  function create(uid: string, b: Record<string, unknown>): Ws | string {
    const u = of(uid);
    const name = String(b.name ?? "").trim();
    if (!name || name.length > 80) return "Name must be 1-80 characters.";
    if (u.ws.size >= 200) return "limit";
    const color = typeof b.color === "string" ? b.color : null;
    const list: TodoListDto = { id: `list_${randomUUID().slice(0, 8)}`, name, color: color && /^#[0-9a-f]{6}$/i.test(color) ? color : null, provider: "vixi", isDefault: false, visible: true, syncState: "synced" };
    d.todoStore(uid).lists.push(list);
    const now = Date.now();
    const brief = normBrief({});
    const w: Ws = {
      id: randomUUID(), name, emoji: typeof b.emoji === "string" ? b.emoji : null, color, kind: KINDS.includes(String(b.kind)) ? b.kind as WorkspaceKind : "general",
      status: "active", goal: String(b.goal ?? "").slice(0, 500), brief, briefVersion: 1, todoListId: list.id, pinned: false, archivedAt: null, lastActiveAt: now, createdAt: now,
      versions: [{ version: 1, actor: "user", sessionId: null, createdAt: now, brief }], log: new Map(),
    };
    u.ws.set(w.id, w);
    for (const sid of dedupe(b.sessionIds)) assign(uid, sid, w.id, "user");
    updated(uid, w);
    return w;
  }
  const sugDto = (uid: string, s: Sug): WorkspaceSuggestion => {
    const w = s.workspaceId ? of(uid).ws.get(s.workspaceId) : null;
    const { workspaceId: _w, dismissedAt: _d, ...rest } = s;
    return { ...rest, workspace: w ? { id: w.id, name: w.name, emoji: w.emoji } : null };
  };

  return {
    /** The `workspace` field of a /v1/sessions row or session.activity frame. */
    sessionWorkspace: sessionWs,
    /** `?workspace=<uuid|none>` on /v1/sessions. */
    matches: (uid: string, sid: string, filter: string | null) => !filter || (filter === "none" ? !of(uid).assign.has(sid) : of(uid).assign.get(sid)?.workspaceId === filter),
    /** Test hook: a suggestion as if the instance made one. */
    suggest(uid: string, b: Record<string, unknown>): WorkspaceSuggestion | null {
      const u = of(uid); const sid = String(b.sessionId ?? "");
      if (!sid || u.assign.has(sid) || u.sugs.get(sid)?.dismissedAt) return null;
      const workspaceId = typeof b.workspaceId === "string" && u.ws.has(b.workspaceId) ? b.workspaceId : null;
      const s: Sug = { sessionId: sid, workspaceId, newName: workspaceId ? null : String(b.newName ?? "New workspace"), newEmoji: workspaceId ? null : (typeof b.newEmoji === "string" ? b.newEmoji : null),
        relatedSessionIds: dedupe(b.relatedSessionIds).filter((x) => x !== sid), confidence: Number(b.confidence ?? 0.7), createdAt: Date.now(), dismissedAt: null };
      u.sugs.set(sid, s);
      const dto = sugDto(uid, s);
      d.push(uid, { ch: "events", kind: "workspace.suggestion", body: { suggestion: dto } });
      return dto;
    },
    /** Test hook: assign as the agent ("auto" shows the undo toast). */
    agentAssign: (uid: string, sid: string, workspaceId: string | null, addedBy: "agent" | "auto" = "auto") => assign(uid, sid, workspaceId, addedBy),
    /** Test hook: a log entry + brief update as the background writer would make. */
    agentLog(uid: string, workspaceId: string, sid: string, b: { summary: string; done?: string[]; next?: string[]; doneAdd?: string[]; factsAdd?: string[] }) {
      const w = of(uid).ws.get(workspaceId); if (!w) return false;
      w.log.set(sid, { sessionId: sid, summary: b.summary, done: dedupe(b.done).slice(0, 10), next: dedupe(b.next).slice(0, 10), updatedAt: Date.now() });
      if (b.doneAdd?.length || b.factsAdd?.length) writeBrief(w, normBrief({ ...w.brief, done: [...w.brief.done, ...(b.doneAdd ?? [])], facts: [...w.brief.facts, ...(b.factsAdd ?? [])] }), "agent");
      updated(uid, w);
      return true;
    },
    reset() { users.clear(); },

    /** True when handled. */
    async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string): Promise<boolean> {
      const p = url.pathname; const m = req.method ?? "GET";
      if (!/^\/v1\/(workspaces|workspace-suggestions)(\/|$)/.test(p) && !/^\/v1\/sessions\/[^/]+\/workspace$/.test(p)) return false;
      const u = of(uid);
      const b = m === "GET" || m === "DELETE" ? {} : await d.body(req).catch(() => ({} as Record<string, unknown>));
      const ok = (body: unknown) => { d.json(res, 200, body); return true; };
      const fail = (status: number, code: string, msg: string) => { d.err(res, status, code, msg); return true; };
      let mm: RegExpExecArray | null;

      if ((mm = /^\/v1\/sessions\/([^/]+)\/workspace$/.exec(p)) && m === "PUT") {
        const sid = decodeURIComponent(mm[1]!); const wid = b.workspaceId ?? null;
        if (wid !== null && (typeof wid !== "string" || !u.ws.has(wid))) return fail(404, "not_found", "No such workspace");
        return ok({ sessionId: sid, workspace: assign(uid, sid, wid as string | null, "user") });
      }
      if (p === "/v1/workspaces" && m === "GET") {
        const all = url.searchParams.get("archived") === "1" || url.searchParams.get("archived") === "true";
        const list = [...u.ws.values()].filter((w) => all || w.archivedAt === null).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActiveAt - a.lastActiveAt);
        return ok({ workspaces: list.map((w) => summary(uid, w)) });
      }
      if (p === "/v1/workspaces" && m === "POST") {
        const w = create(uid, b);
        if (w === "limit") return fail(409, "limit", "You can have up to 200 workspaces.");
        if (typeof w === "string") return fail(400, "invalid", w);
        return ok({ workspace: detail(uid, w) });
      }
      if (p === "/v1/workspace-suggestions" && m === "GET") {
        const sid = url.searchParams.get("session");
        const since = Date.now() - 14 * 86400_000;
        return ok({ suggestions: [...u.sugs.values()].filter((s) => !s.dismissedAt && s.createdAt >= since && (!sid || s.sessionId === sid)).sort((a, b) => b.createdAt - a.createdAt).map((s) => sugDto(uid, s)) });
      }
      if ((mm = /^\/v1\/workspace-suggestions\/([^/]+)\/(accept|dismiss)$/.exec(p)) && m === "POST") {
        const sid = decodeURIComponent(mm[1]!); const s = u.sugs.get(sid);
        if (mm[2] === "dismiss") { if (s) s.dismissedAt = Date.now(); return ok({ ok: true }); }
        if (!s || s.dismissedAt) return fail(404, "not_found", "No such suggestion");
        if (s.workspaceId && u.ws.has(s.workspaceId)) { assign(uid, sid, s.workspaceId, "user"); return ok({ workspace: detail(uid, u.ws.get(s.workspaceId)!) }); }
        const w = create(uid, { name: b.name ?? s.newName, emoji: b.emoji ?? s.newEmoji, sessionIds: [sid, ...s.relatedSessionIds] });
        if (typeof w === "string") return fail(w === "limit" ? 409 : 400, w === "limit" ? "limit" : "invalid", w);
        return ok({ workspace: detail(uid, w) });
      }
      if (!(mm = /^\/v1\/workspaces\/([^/]+)(\/.*)?$/.exec(p))) return false;
      const w = u.ws.get(decodeURIComponent(mm[1]!)); const rest = mm[2] ?? "";
      if (!w) return fail(404, "not_found", "No such workspace");
      if (!rest && m === "GET") return ok({ workspace: detail(uid, w) });
      if (!rest && m === "PATCH") {
        if (typeof b.name === "string") {
          const name = b.name.trim(); if (!name || name.length > 80) return fail(400, "invalid", "Name must be 1-80 characters.");
          w.name = name; const l = d.todoStore(uid).lists.find((x) => x.id === w.todoListId); if (l) l.name = name;
        }
        if (b.emoji !== undefined) w.emoji = (b.emoji as string | null) ?? null;
        if (b.color !== undefined) w.color = (b.color as string | null) ?? null;
        if (KINDS.includes(String(b.kind))) w.kind = b.kind as WorkspaceKind;
        if (STATUSES.includes(String(b.status))) w.status = b.status as WorkspaceStatus;
        if (typeof b.goal === "string") w.goal = b.goal.slice(0, 500);
        if (typeof b.pinned === "boolean") w.pinned = b.pinned;
        if (typeof b.archived === "boolean") w.archivedAt = b.archived ? (w.archivedAt ?? Date.now()) : null;
        updated(uid, w);
        return ok({ workspace: detail(uid, w) });
      }
      if (!rest && m === "DELETE") {
        u.ws.delete(w.id);
        for (const [sid, a] of u.assign) if (a.workspaceId === w.id) u.assign.delete(sid);
        for (const [sid, s] of u.sugs) if (s.workspaceId === w.id) u.sugs.delete(sid);
        d.push(uid, { ch: "events", kind: "workspace.deleted", body: { workspaceId: w.id } });
        return ok({ ok: true });
      }
      if (rest === "/brief" && m === "PUT") {
        const br = (b.brief ?? {}) as Partial<WorkspaceBrief>;
        if (typeof b.expectedVersion === "number" && b.expectedVersion !== w.briefVersion) return fail(409, "version_conflict", "The brief changed since you loaded it.");
        if (String(br.summary ?? "").length > 800) return fail(400, "invalid", "Summary is too long.");
        writeBrief(w, normBrief(br), "user"); updated(uid, w);
        return ok({ workspace: detail(uid, w) });
      }
      if (rest === "/brief/revert" && m === "POST") {
        const v = w.versions.find((x) => x.version === b.version);
        if (!v) return fail(404, "not_found", "No such brief version");
        writeBrief(w, v.brief, "user"); updated(uid, w);
        return ok({ workspace: detail(uid, w) });
      }
      if (rest === "/brief/versions" && m === "GET") return ok({ versions: w.versions });
      return false;
    },
  };
}
