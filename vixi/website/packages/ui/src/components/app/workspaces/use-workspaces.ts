"use client";
// The live workspaces store (workspaces contract §C/§D7): one per signed-in account (module singleton), shown from a small
// localStorage cache first, then revalidated. Live updates come from the realtime events workspace.updated /
// workspace.deleted / session.workspace / workspace.suggestion (and todo.changed for an open workspace's Next up).
// Pure state changes live in lib/workspaces-ui.ts; this file owns fetching, events and the write calls.
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import {
  SESSION_WORKSPACE, WORKSPACE_DELETED, WORKSPACE_SUGGESTION, WORKSPACE_UPDATED, applySessionWorkspace, applyWorkspaceDeleted,
  type CreateWorkspaceBody, type HermesClient, type Session, type SessionWorkspace, type SessionWorkspaceEvent, type UpdateWorkspaceBody,
  type WorkspaceBrief, type WorkspaceDeletedEvent, type WorkspaceDetail, type WorkspaceSuggestion, type WorkspaceSuggestionEvent,
  type WorkspaceSummary, type WorkspaceUpdatedEvent,
} from "@hermes/client";
import { errorMessage } from "../../../lib/hermes";
import { mergeSummary, sortWorkspaces, toSessionWorkspace, toSummary, toggleTodo, upsertWorkspace } from "../../../lib/workspaces-ui";
import { useApp } from "../app-root";

export interface WorkspacesState {
  /** null until the first answer (or the cache) arrives. */
  list: WorkspaceSummary[] | null;
  error: string | null;
  details: Record<string, WorkspaceDetail>;
  detailErrors: Record<string, string>;
  /** Open suggestions by chat id. */
  suggestions: Record<string, WorkspaceSuggestion>;
  /** Assignments this client learned from events or its own writes, by chat id (null = removed). Lets the header chip of a
   *  chat that is not in the loaded session list stay right. */
  assigned: Record<string, SessionWorkspace | null>;
}
const EMPTY: WorkspacesState = { list: null, error: null, details: {}, detailErrors: {}, suggestions: {}, assigned: {} };
const KEY = (uid: string) => `vixi:workspaces:${uid}`;
const STALE_MS = 30_000;
const kv = (): Storage | null => { try { return localStorage; } catch { return null; } };

type Listener = (e: { kind: "auto"; sessionId: string; workspace: SessionWorkspace; prev: SessionWorkspace | null }) => void;

export class WorkspacesStore {
  state: WorkspacesState = EMPTY;
  private subs = new Set<() => void>();
  private loadedAt = 0;
  private inflight = new Map<string, Promise<unknown>>();
  private attached = 0;
  private offs: Array<() => void> = [];
  private autoListeners = new Set<Listener>();

  constructor(public client: HermesClient, public uid: string) {
    try {
      const raw = JSON.parse(kv()?.getItem(KEY(uid)) ?? "null") as { list?: WorkspaceSummary[] } | null;
      if (Array.isArray(raw?.list)) this.state = { ...EMPTY, list: sortWorkspaces(raw.list) };
    } catch { /* junk */ }
  }

  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  get = () => this.state;
  private set(patch: Partial<WorkspacesState> | ((s: WorkspacesState) => Partial<WorkspacesState>)) {
    const p = typeof patch === "function" ? patch(this.state) : patch;
    const listChanged = p.list !== undefined && p.list !== this.state.list;
    this.state = { ...this.state, ...p };
    for (const f of this.subs) f();
    if (listChanged) try { kv()?.setItem(KEY(this.uid), JSON.stringify({ list: this.state.list })); } catch { /* quota */ }
  }
  private once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const cur = this.inflight.get(key) as Promise<T> | undefined;
    if (cur) return cur;
    const p = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  // ---------- reads ----------
  load(force = false): Promise<void> {
    if (!force && this.state.list && Date.now() - this.loadedAt < STALE_MS) return Promise.resolve();
    return this.once("list", async () => {
      try {
        const list = await this.client.workspaces();
        this.loadedAt = Date.now();
        this.set({ list: sortWorkspaces(list), error: null });
      } catch (e) { this.set({ error: errorMessage(e) }); }
    });
  }
  loadDetail(id: string): Promise<void> {
    return this.once(`d:${id}`, async () => {
      try {
        const d = await this.client.workspace(id);
        this.putDetail(d);
        this.set((s) => { const { [id]: _, ...rest } = s.detailErrors; return { detailErrors: rest }; });
      } catch (e) { this.set((s) => ({ detailErrors: { ...s.detailErrors, [id]: errorMessage(e) } })); }
    });
  }
  loadSuggestion(sessionId: string): Promise<void> {
    return this.once(`s:${sessionId}`, async () => {
      try {
        const list = await this.client.workspaceSuggestions(sessionId);
        const s = list.find((x) => x.sessionId === sessionId);
        this.set((st) => { const { [sessionId]: _, ...rest } = st.suggestions; return { suggestions: s ? { ...rest, [sessionId]: s } : rest }; });
      } catch { /* older control: no suggestions */ }
    });
  }
  private putDetail(d: WorkspaceDetail) {
    this.set((s) => ({ details: { ...s.details, [d.id]: d }, list: s.list ? upsertWorkspace(s.list, toSummary(d)) : s.list }));
  }

  // ---------- realtime ----------
  /** Called by each mounted hook; the first one subscribes to the events, the last one to unmount unsubscribes. */
  attach(onEvent: (kind: string, fn: (body: unknown) => void) => () => void): () => void {
    if (this.attached++ === 0) {
      this.offs = [
        onEvent(WORKSPACE_UPDATED, (b) => this.onUpdated(b as WorkspaceUpdatedEvent)),
        onEvent(WORKSPACE_DELETED, (b) => this.onDeleted(b as WorkspaceDeletedEvent)),
        onEvent(SESSION_WORKSPACE, (b) => this.onSessionWorkspace(b as SessionWorkspaceEvent)),
        onEvent(WORKSPACE_SUGGESTION, (b) => this.onSuggestion(b as WorkspaceSuggestionEvent)),
        onEvent("todo.changed", () => this.refreshOpenDetails()),
      ];
    }
    return () => { if (--this.attached === 0) { this.offs.forEach((o) => o()); this.offs = []; } };
  }
  onAutoAssign(fn: Listener) { this.autoListeners.add(fn); return () => { this.autoListeners.delete(fn); }; }

  private onUpdated(e: WorkspaceUpdatedEvent) {
    const w = e?.workspace;
    if (!w || typeof w.id !== "string") return;
    this.set((s) => ({
      list: upsertWorkspace(s.list ?? [], w),
      details: s.details[w.id] ? { ...s.details, [w.id]: mergeSummary(s.details[w.id]!, w) } : s.details,
    }));
    // Brief / log / todos may have changed too: refresh an open page quietly.
    if (this.state.details[w.id]) void this.loadDetail(w.id);
  }
  private onDeleted(e: WorkspaceDeletedEvent) {
    const id = e?.workspaceId;
    if (typeof id !== "string") return;
    this.set((s) => {
      const { [id]: _, ...details } = s.details;
      const assigned = Object.fromEntries(Object.entries(s.assigned).map(([k, v]) => [k, v?.id === id ? null : v]));
      return { list: (s.list ?? []).filter((w) => w.id !== id), details, assigned };
    });
  }
  private onSessionWorkspace(e: SessionWorkspaceEvent) {
    if (!e || typeof e.sessionId !== "string") return;
    const prev = this.state.assigned[e.sessionId] ?? null;
    this.set((s) => {
      const { [e.sessionId]: _, ...suggestions } = s.suggestions;
      return { assigned: { ...s.assigned, [e.sessionId]: e.workspace ?? null }, suggestions };
    });
    if (e.workspace && e.workspace.addedBy !== "user" && prev?.id !== e.workspace.id) {
      for (const f of this.autoListeners) f({ kind: "auto", sessionId: e.sessionId, workspace: e.workspace, prev });
    }
    // Counts changed: the server also sends workspace.updated, but an older build may not.
    void this.load(true);
  }
  private onSuggestion(e: WorkspaceSuggestionEvent) {
    const s = e?.suggestion;
    if (!s || typeof s.sessionId !== "string") return;
    this.set((st) => ({ suggestions: { ...st.suggestions, [s.sessionId]: s } }));
  }
  private refreshOpenDetails() {
    for (const id of Object.keys(this.state.details)) void this.loadDetail(id);
  }

  // ---------- writes (each throws on failure; callers toast) ----------
  async create(body: CreateWorkspaceBody): Promise<WorkspaceDetail> {
    const d = await this.client.createWorkspace(body);
    this.putDetail(d);
    for (const sid of body.sessionIds ?? []) this.noteAssigned(sid, toSessionWorkspace(d));
    return d;
  }
  async update(id: string, patch: UpdateWorkspaceBody): Promise<WorkspaceDetail> {
    const before = this.state.list?.find((w) => w.id === id);
    if (before) this.set((s) => ({ list: upsertWorkspace(s.list ?? [], { ...before, ...patch, archived: patch.archived ?? before.archived } as WorkspaceSummary) }));
    try {
      const d = await this.client.updateWorkspace(id, patch);
      this.putDetail(d);
      return d;
    } catch (e) {
      if (before) this.set((s) => ({ list: upsertWorkspace(s.list ?? [], before, true).filter((w) => !w.archived || w.id !== id || before.archived) }));
      throw e;
    }
  }
  async remove(id: string): Promise<void> {
    await this.client.deleteWorkspace(id);
    this.onDeleted({ workspaceId: id });
  }
  async setBrief(id: string, brief: WorkspaceBrief, expectedVersion?: number): Promise<WorkspaceDetail> {
    const d = await this.client.setWorkspaceBrief(id, brief, expectedVersion);
    this.putDetail(d);
    return d;
  }
  async revertBrief(id: string, version: number): Promise<WorkspaceDetail> {
    const d = await this.client.revertWorkspaceBrief(id, version);
    this.putDetail(d);
    return d;
  }
  /** Moves a chat (null = out of its workspace). Resolves once control has it (a new chat's first send waits on this). */
  async moveSession(sessionId: string, workspaceId: string | null): Promise<SessionWorkspace | null> {
    const r = await this.client.setSessionWorkspace(sessionId, workspaceId);
    this.noteAssigned(sessionId, r.workspace ?? null);
    void this.load(true);
    for (const id of Object.keys(this.state.details)) if (id === workspaceId || this.state.details[id]!.log.some((l) => l.sessionId === sessionId)) void this.loadDetail(id);
    return r.workspace ?? null;
  }
  noteAssigned(sessionId: string, ws: SessionWorkspace | null) {
    this.set((s) => { const { [sessionId]: _, ...suggestions } = s.suggestions; return { assigned: { ...s.assigned, [sessionId]: ws }, suggestions }; });
  }
  async acceptSuggestion(sessionId: string, override?: { name?: string; emoji?: string }): Promise<WorkspaceDetail> {
    const d = await this.client.acceptWorkspaceSuggestion(sessionId, override);
    this.putDetail(d);
    this.noteAssigned(sessionId, toSessionWorkspace(d));
    return d;
  }
  async dismissSuggestion(sessionId: string): Promise<void> {
    this.set((s) => { const { [sessionId]: _, ...suggestions } = s.suggestions; return { suggestions }; });
    await this.client.dismissWorkspaceSuggestion(sessionId);
  }
  /** Next up: check/uncheck (optimistic, rolled back on failure). */
  async setTodoDone(workspaceId: string, todoId: string, done: boolean): Promise<void> {
    const d = this.state.details[workspaceId];
    if (d) this.putDetail(toggleTodo(d, todoId, done));
    try { await this.client.time.updateTodo(todoId, { done }); }
    catch (e) { if (d) this.putDetail(toggleTodo(this.state.details[workspaceId] ?? d, todoId, !done)); throw e; }
    void this.loadDetail(workspaceId);
  }
  async addTodo(workspaceId: string, title: string): Promise<void> {
    const d = this.state.details[workspaceId];
    if (!d?.todoListId) throw new Error("no list");
    await this.client.time.createTodo({ title, listId: d.todoListId });
    await this.loadDetail(workspaceId);
  }
}

const stores = new Map<string, WorkspacesStore>();
export function workspacesStoreFor(client: HermesClient, uid: string): WorkspacesStore {
  let s = stores.get(uid);
  if (!s || s.client !== client) { s = new WorkspacesStore(client, uid); stores.set(uid, s); }
  return s;
}

/** The store + its state, subscribed to the live events while mounted. Loads the list (cached for 30 s). */
export function useWorkspaces(): { store: WorkspacesStore; state: WorkspacesState } {
  const { client, user, onEvent } = useApp();
  const store = useMemo(() => workspacesStoreFor(client, user.id), [client, user.id]);
  const state = useSyncExternalStore(store.subscribe, store.get, () => EMPTY);
  useEffect(() => store.attach(onEvent), [store, onEvent]);
  useEffect(() => { void store.load(); }, [store]);
  return { store, state };
}

/** One workspace's detail (fetched on mount and when `id` changes; kept live by the events). */
export function useWorkspace(id: string | null) {
  const { store, state } = useWorkspaces();
  useEffect(() => { if (id) void store.loadDetail(id); }, [store, id]);
  const detail = id ? state.details[id] ?? null : null;
  const summary = id ? state.list?.find((w) => w.id === id) ?? null : null;
  return { store, detail, summary, error: id ? state.detailErrors[id] ?? null : null, reload: useCallback(() => (id ? store.loadDetail(id) : Promise.resolve()), [store, id]) };
}

/** A chat's workspace as the header shows it: what this client learned last (events, own writes), else the session row. */
export function useSessionWorkspace(sessionId: string | null, fromRow: SessionWorkspace | null | undefined): SessionWorkspace | null {
  const { state } = useWorkspaces();
  if (!sessionId) return null;
  const known = sessionId in state.assigned ? state.assigned[sessionId]! : fromRow ?? null;
  if (!known) return null;
  // The workspace's current name/emoji/colour (a rename elsewhere shows at once); gone when it was deleted.
  const w = state.list?.find((x) => x.id === known.id);
  if (state.list && !w && state.list.length && !state.details[known.id]) return known;
  return w ? { ...known, name: w.name, emoji: w.emoji, color: w.color } : known;
}

/** Keeps the chat list's `workspace` fields live (session.workspace, workspace.deleted). Mount once in chat.tsx with its setSessions. */
export function useSessionWorkspaceEvents(setSessions: Dispatch<SetStateAction<Session[] | null>>) {
  const { onEvent } = useApp();
  const setRef = useRef(setSessions);
  setRef.current = setSessions;
  useEffect(() => {
    const a = onEvent(SESSION_WORKSPACE, (b) => setRef.current((l) => (l ? applySessionWorkspace(l, b as SessionWorkspaceEvent) : l)));
    const d = onEvent(WORKSPACE_DELETED, (b) => { const id = (b as WorkspaceDeletedEvent)?.workspaceId; if (typeof id === "string") setRef.current((l) => (l ? applyWorkspaceDeleted(l, id) : l)); });
    return () => { a(); d(); };
  }, [onEvent]);
}
