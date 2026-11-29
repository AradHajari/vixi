// Workspaces (docs/handoffs/workspaces-contract.md E): the account's workspaces, chat suggestions and the auto-assign
// notice, kept live by the WS events. A chat's own workspace lives on its Session row (main store), so the list, the chat
// header and the workspace screen all read the same thing.
import {
  applySessionWorkspace, applyWorkspaceDeleted, SESSION_WORKSPACE, WORKSPACE_DELETED, WORKSPACE_SUGGESTION, WORKSPACE_UPDATED,
  HermesApiError, type CreateWorkspaceBody, type Session, type SessionWorkspace, type UpdateWorkspaceBody, type WorkspaceBrief, type WorkspaceDetail,
  type WorkspaceSummary, type WorkspaceSuggestion, type WorkspaceTodo,
} from "@hermes/client";
import { CLOUD_ORIGIN } from "./liveSessions";
import { useRef, useSyncExternalStore } from "react";
import { hermes } from "./hermes";
import { getState as getMain, refreshSessions, setState as setMain, upsertSession } from "./store";

export interface WsState {
  /** null until loaded. Pinned first, then most recently active (the server's order; local edits keep it). */
  list: WorkspaceSummary[] | null;
  /** Open workspace screens: the full detail by id. */
  details: Record<string, WorkspaceDetail>;
  /** Not dismissed suggestions by chat id. */
  suggestions: Record<string, WorkspaceSuggestion>;
  /** Vixi just put this chat into a workspace by itself: the chat shows "Added to X · Undo" once. */
  autoAdded: { sessionId: string; workspace: SessionWorkspace; at: number } | null;
}
const EMPTY: WsState = { list: null, details: {}, suggestions: {}, autoAdded: null };
let state: WsState = EMPTY;
const subs = new Set<() => void>();
function set(p: Partial<WsState> | ((s: WsState) => Partial<WsState>)) {
  state = { ...state, ...(typeof p === "function" ? p(state) : p) };
  subs.forEach((f) => f());
}
export const getWorkspaces = () => state;
export function resetWorkspaces() { state = EMPTY; subs.forEach((f) => f()); }

/** Selector hook; the result is cached per state object so derived arrays stay referentially stable. */
export function useWorkspaces<T>(sel: (s: WsState) => T): T {
  const memo = useRef<{ s: WsState | null; v: T | undefined }>({ s: null, v: undefined });
  const get = () => {
    if (memo.current.s !== state) memo.current = { s: state, v: sel(state) };
    return memo.current.v as T;
  };
  return useSyncExternalStore((l) => { subs.add(l); return () => { subs.delete(l); }; }, get, get);
}

// ---------- pure helpers ----------
const rank = (w: WorkspaceSummary) => (w.archived ? 2 : 0) - (w.pinned ? 1 : 0);
export function sortWorkspaces(l: WorkspaceSummary[]): WorkspaceSummary[] {
  return [...l].sort((a, b) => rank(a) - rank(b) || b.lastActiveAt - a.lastActiveAt);
}
const summaryOf = (d: WorkspaceDetail): WorkspaceSummary => {
  const { brief: _b, briefVersion: _v, todos: _t, log: _l, ...s } = d;
  return s;
};
export const asSessionWorkspace = (w: Pick<WorkspaceSummary, "id" | "name" | "emoji" | "color">, addedBy: SessionWorkspace["addedBy"] = "user"): SessionWorkspace =>
  ({ id: w.id, name: w.name, emoji: w.emoji, color: w.color, addedBy });
/** The emoji or a neutral folder mark. */
export const wsEmoji = (w: { emoji: string | null } | null | undefined) => w?.emoji || "📁";

/**
 * Sessions grouped for the Workspaces view: one section per (unarchived) workspace in list order, chats newest first,
 * then "No workspace". Workspaces with no loaded chats still get a section (the header shows the server's count).
 */
export function workspaceSections(sessions: Session[], list: WorkspaceSummary[]): Array<{ key: string; workspace: WorkspaceSummary | null; data: Session[] }> {
  const by = new Map<string, Session[]>();
  const none: Session[] = [];
  for (const s of sessions) {
    const id = s.workspace?.id;
    if (id) (by.get(id) ?? by.set(id, []).get(id)!).push(s); else none.push(s);
  }
  const out: Array<{ key: string; workspace: WorkspaceSummary | null; data: Session[] }> = list.filter((w) => !w.archived).map((w) => ({ key: w.id, workspace: w, data: by.get(w.id) ?? [] }));
  // Chats in a workspace this list does not know yet (just created elsewhere): under No workspace until the refetch.
  const known = new Set(out.map((x) => x.key));
  for (const [id, rows] of by) if (!known.has(id)) none.push(...rows);
  out.push({ key: "none", workspace: null, data: none });
  return out;
}

// ---------- applying server data ----------
function applySummary(w: WorkspaceSummary) {
  set((s) => {
    const list = s.list ? sortWorkspaces([w, ...s.list.filter((x) => x.id !== w.id)]) : s.list;
    const d = s.details[w.id];
    return { list, details: d ? { ...s.details, [w.id]: { ...d, ...w } } : s.details };
  });
  // Rename / emoji: the chat rows that carry it follow.
  const rows = getMain().sessions;
  if (rows.some((r) => r.workspace?.id === w.id && (r.workspace.name !== w.name || r.workspace.emoji !== w.emoji || r.workspace.color !== w.color))) {
    setMain({ sessions: rows.map((r) => (r.workspace?.id === w.id ? { ...r, workspace: { ...r.workspace, name: w.name, emoji: w.emoji, color: w.color } } : r)) });
  }
}
function applyDetail(d: WorkspaceDetail) {
  set((s) => ({ details: { ...s.details, [d.id]: d } }));
  applySummary(summaryOf(d));
}
function applyRemoved(id: string) {
  set((s) => {
    const details = { ...s.details }; delete details[id];
    return { list: s.list?.filter((w) => w.id !== id) ?? null, details };
  });
  const rows = getMain().sessions, next = applyWorkspaceDeleted(rows, id);
  if (next !== rows) setMain({ sessions: next });
}
function applyAssignment(sessionId: string, workspace: SessionWorkspace | null) {
  const rows = getMain().sessions, next = applySessionWorkspace(rows, { sessionId, workspace });
  if (next !== rows) setMain({ sessions: next });
  if (workspace) dropSuggestion(sessionId);
}
const dropSuggestion = (sessionId: string) => {
  if (!state.suggestions[sessionId]) return;
  set((s) => { const m = { ...s.suggestions }; delete m[sessionId]; return { suggestions: m }; });
};

// ---------- loads ----------
let listInflight: Promise<void> | null = null;
export function loadWorkspaces(): Promise<void> {
  return (listInflight ??= hermes.workspaces().then((l) => set({ list: sortWorkspaces(l) }), () => undefined).finally(() => { listInflight = null; }));
}
export async function loadWorkspace(id: string): Promise<WorkspaceDetail | null> {
  try { const d = await hermes.workspace(id); applyDetail(d); return d; } catch (e) {
    if ((e as { status?: number }).status === 404) applyRemoved(id);
    throw e;
  }
}
export async function loadSuggestion(sessionId: string) {
  try {
    const l = await hermes.workspaceSuggestions(sessionId);
    const sug = l.find((x) => x.sessionId === sessionId);
    if (sug) set((s) => ({ suggestions: { ...s.suggestions, [sessionId]: sug } }));
  } catch { /* older control: no suggestions */ }
}

// ---------- writes ----------
export async function createWorkspace(body: CreateWorkspaceBody): Promise<WorkspaceDetail> {
  const d = await hermes.createWorkspace(body);
  if (!state.list) set({ list: [] });
  applyDetail(d);
  for (const sid of body.sessionIds ?? []) applyAssignment(sid, asSessionWorkspace(d));
  return d;
}
/** Optimistic on the list and the open detail; restored if the server refuses. */
export async function updateWorkspace(id: string, patch: UpdateWorkspaceBody): Promise<WorkspaceDetail> {
  const before = state;
  const cur = state.list?.find((w) => w.id === id) ?? (state.details[id] ? summaryOf(state.details[id]!) : null);
  if (cur) applySummary({ ...cur, ...patch, emoji: patch.emoji === undefined ? cur.emoji : patch.emoji, color: patch.color === undefined ? cur.color : patch.color } as WorkspaceSummary);
  try { const d = await hermes.updateWorkspace(id, patch); applyDetail(d); return d; } catch (e) { set({ list: before.list, details: before.details }); throw e; }
}
export async function deleteWorkspace(id: string) {
  await hermes.deleteWorkspace(id);
  applyRemoved(id);
}
/** Moves a chat (null = out of its workspace). Resolves once control has it, so a first message after it gets the block. */
export async function setSessionWorkspace(sessionId: string, workspaceId: string | null): Promise<SessionWorkspace | null> {
  const before = getMain().sessions.find((s) => s.id === sessionId)?.workspace;
  const target = workspaceId ? state.list?.find((w) => w.id === workspaceId) : null;
  applyAssignment(sessionId, target ? asSessionWorkspace(target) : null);
  try {
    const r = await hermes.setSessionWorkspace(sessionId, workspaceId);
    applyAssignment(sessionId, r.workspace ?? null);
    dropSuggestion(sessionId);
    void loadWorkspaces(); // counts
    return r.workspace ?? null;
  } catch (e) { applyAssignment(sessionId, before ?? null); throw e; }
}
/** New workspace holding this chat (from the chat menu or the move sheet). */
export const createWorkspaceFor = (sessionId: string, name: string, emoji?: string | null) =>
  createWorkspace({ name, ...(emoji ? { emoji } : {}), sessionIds: [sessionId] });

export async function acceptSuggestion(sessionId: string): Promise<WorkspaceDetail> {
  const d = await hermes.acceptWorkspaceSuggestion(sessionId);
  dropSuggestion(sessionId);
  if (!state.list) set({ list: [] });
  applyDetail(d);
  applyAssignment(sessionId, asSessionWorkspace(d));
  void loadWorkspaces();
  void refreshSessions(); // related chats moved too
  return d;
}
export async function dismissSuggestion(sessionId: string) {
  dropSuggestion(sessionId);
  await hermes.dismissWorkspaceSuggestion(sessionId).catch(() => undefined);
}
/** Saves an edited brief. A brief Vixi changed meanwhile: throws `version_conflict` after loading the newer one. */
export async function saveBrief(id: string, brief: WorkspaceBrief, expectedVersion?: number): Promise<WorkspaceDetail> {
  try { const d = await hermes.setWorkspaceBrief(id, brief, expectedVersion); applyDetail(d); return d; } catch (e) {
    if (e instanceof HermesApiError && e.code === "version_conflict") void loadWorkspace(id).catch(() => undefined);
    throw e;
  }
}
function patchTodos(id: string, fn: (t: WorkspaceTodo[]) => WorkspaceTodo[]) {
  const d = state.details[id];
  if (d) set((s) => ({ details: { ...s.details, [id]: { ...d, todos: fn(d.todos) } } }));
}
/** Checks a next-up todo off (or back on); optimistic, the detail refetches after. */
export async function toggleWorkspaceTodo(id: string, todo: WorkspaceTodo) {
  const done = !todo.done;
  patchTodos(id, (l) => l.map((t) => (t.id === todo.id ? { ...t, done } : t)));
  try { await hermes.time.updateTodo(todo.id, { done }); } catch (e) { patchTodos(id, (l) => l.map((t) => (t.id === todo.id ? { ...t, done: !done } : t))); throw e; }
  void loadWorkspace(id).catch(() => undefined);
}
/** Adds a next-up todo to the workspace's list. */
export async function addWorkspaceTodo(id: string, title: string) {
  const d = state.details[id];
  if (!d?.todoListId) throw new Error("This workspace has no todo list.");
  const tmp: WorkspaceTodo = { id: `tmp_${Date.now()}`, title, done: false, assignee: "me", dueDate: null, sessionId: null };
  patchTodos(id, (l) => [...l.filter((t) => !t.done), tmp, ...l.filter((t) => t.done)]);
  try { await hermes.time.createTodo({ title, listId: d.todoListId }); } catch (e) { patchTodos(id, (l) => l.filter((t) => t.id !== tmp.id)); throw e; }
  void loadWorkspace(id).catch(() => undefined);
}
/**
 * Continue in a workspace: a new chat, assigned (the PUT awaited, so its first turn already carries the workspace), then
 * the caller opens it. Returns the new chat id.
 */
export async function newChatInWorkspace(id: string): Promise<string> {
  const s = await hermes.createSession();
  void hermes.setSessionOrigin(s.id, CLOUD_ORIGIN).catch(() => {});
  const w = state.list?.find((x) => x.id === id) ?? state.details[id];
  upsertSession({ ...s, last_active: Date.now() / 1000, ...(w ? { workspace: asSessionWorkspace(w) } : {}) });
  await setSessionWorkspace(s.id, id);
  return s.id;
}
export const clearAutoAdded = () => set({ autoAdded: null });

// ---------- realtime ----------
export const WS_KINDS = new Set([WORKSPACE_UPDATED, WORKSPACE_DELETED, SESSION_WORKSPACE, WORKSPACE_SUGGESTION]);
const refetchT = new Map<string, ReturnType<typeof setTimeout>>();
/** One events frame of the four workspace kinds. */
export function onWorkspaceFrame(kind: string, body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  if (kind === WORKSPACE_UPDATED && b.workspace && typeof b.workspace === "object") {
    const w = b.workspace as WorkspaceSummary;
    if (typeof w.id !== "string") return;
    if (!state.list) set({ list: [] });
    applySummary(w);
    // An open workspace screen refetches its brief / log / todos (debounced: a writer turn sends a few).
    if (state.details[w.id]) {
      clearTimeout(refetchT.get(w.id));
      refetchT.set(w.id, setTimeout(() => { refetchT.delete(w.id); void loadWorkspace(w.id).catch(() => undefined); }, 400));
    }
  } else if (kind === WORKSPACE_DELETED && typeof b.workspaceId === "string") {
    applyRemoved(b.workspaceId);
  } else if (kind === SESSION_WORKSPACE && typeof b.sessionId === "string") {
    const ws = (b.workspace && typeof b.workspace === "object" ? b.workspace : null) as SessionWorkspace | null;
    const had = getMain().sessions.find((s) => s.id === b.sessionId)?.workspace?.id ?? null;
    applyAssignment(b.sessionId, ws);
    if (ws && ws.addedBy !== "user" && had !== ws.id) set({ autoAdded: { sessionId: b.sessionId, workspace: ws, at: Date.now() } });
    void loadWorkspaces();
  } else if (kind === WORKSPACE_SUGGESTION && b.suggestion && typeof b.suggestion === "object") {
    const sug = b.suggestion as WorkspaceSuggestion;
    if (typeof sug.sessionId === "string") set((s) => ({ suggestions: { ...s.suggestions, [sug.sessionId]: sug } }));
  }
}
