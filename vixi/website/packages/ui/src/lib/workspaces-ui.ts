// Pure helpers for workspaces (docs/handoffs/workspaces-contract.md §D). Unit tested in workspaces-ui.test.ts. No React:
// the store (components/app/workspaces/use-workspaces.ts), the sidebar section, the page and the chips call these.
import type {
  Session, SessionWorkspace, WorkspaceBrief, WorkspaceDetail, WorkspaceKind, WorkspaceStatus, WorkspaceSuggestion, WorkspaceSummary, WorkspaceTodo,
} from "@hermes/client";
import { sessionTime, type SessionLike } from "./chat-ui";

export const WORKSPACE_KINDS: WorkspaceKind[] = ["general", "learning", "jobs", "coding", "research", "personal"];
export const WORKSPACE_STATUSES: WorkspaceStatus[] = ["active", "paused", "done"];
/** Swatches offered for a workspace (hex, as todo list colours: the workspace's todo list copies it). */
export const WORKSPACE_COLORS = ["#5b4ff5", "#2f7cf6", "#0fa3a3", "#1db46f", "#e0a100", "#f06a2b", "#e5484d", "#c04fd8"] as const;
/** A starting emoji per kind (the user can pick another). */
export const KIND_EMOJI: Record<WorkspaceKind, string> = { general: "📁", learning: "📚", jobs: "💼", coding: "💻", research: "🔎", personal: "🌱" };
export const EMOJI_CHOICES = ["📁", "📚", "💼", "💻", "🔎", "🌱", "🧪", "⚛️", "✍️", "🎨", "📈", "🏠", "✈️", "🎯", "🧠", "🎓", "🛠️", "💡", "🗂️", "❤️"] as const;

/** Contract §A limits (the server enforces them too; the UI trims so a save never bounces). */
export const BRIEF_LIMITS = { summary: 800, doneItems: 30, factItems: 20, item: 200 } as const;
export const NAME_MAX = 80;
export const GOAL_MAX = 500;

export const workspaceHref = (id: string) => `/app/w/${encodeURIComponent(id)}`;
/** A new chat that belongs to `id` from its first message (chat.tsx assigns the session before the first send). */
export const NEW_CHAT_PARAM = "ws";
export const newChatInWorkspaceHref = (id: string) => `/app?${NEW_CHAT_PARAM}=${encodeURIComponent(id)}`;

/** Pinned first, then most recently active, then name (the server's order; applied again after live upserts). */
export function sortWorkspaces<W extends Pick<WorkspaceSummary, "pinned" | "lastActiveAt" | "name">>(list: W[]): W[] {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActiveAt - a.lastActiveAt || a.name.localeCompare(b.name));
}

/** The list with one workspace inserted or replaced (archived ones drop out unless `keepArchived`). */
export function upsertWorkspace(list: WorkspaceSummary[], w: WorkspaceSummary, keepArchived = false): WorkspaceSummary[] {
  const rest = list.filter((x) => x.id !== w.id);
  return sortWorkspaces(w.archived && !keepArchived ? rest : [...rest, w]);
}

/** A detail with the summary fields of a newer summary (brief/todos/log stay until the detail is refetched). */
export function mergeSummary(d: WorkspaceDetail, s: WorkspaceSummary): WorkspaceDetail {
  return { ...d, ...s, brief: d.brief, briefVersion: d.briefVersion, todos: d.todos, log: d.log };
}

/** The summary part of a detail (what the list holds). */
export function toSummary(d: WorkspaceDetail): WorkspaceSummary {
  const { brief: _b, briefVersion: _v, todos: _t, log: _l, ...s } = d;
  return s;
}

/** The chat-row/chip form of a workspace. */
export function toSessionWorkspace(w: Pick<WorkspaceSummary, "id" | "name" | "emoji" | "color">, addedBy: SessionWorkspace["addedBy"] = "user"): SessionWorkspace {
  return { id: w.id, name: w.name, emoji: w.emoji, color: w.color, addedBy };
}

export interface WorkspaceGroup<S> { key: string; label: string; emoji: string | null; color: string | null; none: boolean; pinned: boolean; items: S[] }
/** Chats grouped by workspace for the sidebar's "Group by: Workspace". Inside a group newest first; groups ordered pinned
 *  first, then by their newest chat; "No workspace" (`noneLabel`) always last. A workspace's current name/emoji/colour
 *  from `workspaces` wins over the copy on the chat row (a rename shows at once). */
export function groupByWorkspace<S extends Pick<Session, "workspace"> & SessionLike>(
  list: S[], workspaces: Pick<WorkspaceSummary, "id" | "name" | "emoji" | "color" | "pinned">[] | null, noneLabel: string,
): WorkspaceGroup<S>[] {
  const known = new Map((workspaces ?? []).map((w) => [w.id, w]));
  const sorted = list.map((s, i) => ({ s, i, t: sessionTime(s) })).sort((a, b) => b.t - a.t || a.i - b.i);
  const groups = new Map<string, WorkspaceGroup<S> & { at: number }>();
  for (const { s, t } of sorted) {
    const ws = s.workspace ?? null;
    const key = ws ? ws.id : "";
    let g = groups.get(key);
    if (!g) {
      const k = ws ? known.get(ws.id) : undefined;
      g = { key: key || "none", label: ws ? k?.name ?? ws.name : noneLabel, emoji: ws ? (k ? k.emoji : ws.emoji) : null, color: ws ? (k ? k.color : ws.color) : null, none: !ws, pinned: !!k?.pinned, items: [], at: t };
      groups.set(key, g);
    }
    g.items.push(s);
  }
  return [...groups.values()]
    .sort((a, b) => Number(a.none) - Number(b.none) || Number(b.pinned) - Number(a.pinned) || b.at - a.at)
    .map(({ at: _at, ...g }) => g);
}

/** Chats in one workspace (`"none"` = in no workspace). Unknown assignment (`workspace` absent) counts as none. */
export function filterByWorkspace<S extends Pick<Session, "workspace">>(list: S[], id: string | "all" | "none"): S[] {
  if (id === "all") return list;
  if (id === "none") return list.filter((s) => !s.workspace);
  return list.filter((s) => s.workspace?.id === id);
}

/* ---------------- brief editing ---------------- */

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
/** One item per non-empty line, trimmed, de-duplicated (case-insensitive), each ≤ 200 chars. */
export function linesToItems(text: string, max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const v = clip(raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim(), BRIEF_LIMITS.item);
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
  }
  // Done keeps the newest (the end of the list), facts keep the first ones: both drop from the start/end as the server does.
  return out.length > max ? out.slice(out.length - max) : out;
}
export const itemsToLines = (items: string[]) => items.join("\n");

/** A brief within the contract's limits. */
export function clampBrief(b: WorkspaceBrief): WorkspaceBrief {
  return {
    summary: clip(b.summary.trim(), BRIEF_LIMITS.summary),
    done: linesToItems(itemsToLines(b.done), BRIEF_LIMITS.doneItems),
    facts: linesToItems(itemsToLines(b.facts), BRIEF_LIMITS.factItems),
  };
}
export const briefEmpty = (b: WorkspaceBrief | null | undefined) => !b || (!b.summary.trim() && !b.done.length && !b.facts.length);
export const sameBrief = (a: WorkspaceBrief, b: WorkspaceBrief) => JSON.stringify(clampBrief(a)) === JSON.stringify(clampBrief(b));

/* ---------------- todos ---------------- */

/** Open todos (server order) and done ones (collapsed under "Done"). */
export function splitTodos(todos: WorkspaceTodo[]): { open: WorkspaceTodo[]; done: WorkspaceTodo[] } {
  return { open: todos.filter((t) => !t.done), done: todos.filter((t) => t.done) };
}
/** A todo toggled in a detail (optimistic), with `openTodos` kept in step. */
export function toggleTodo(d: WorkspaceDetail, id: string, done: boolean): WorkspaceDetail {
  let delta = 0;
  const todos = d.todos.map((t) => { if (t.id !== id || t.done === done) return t; delta += done ? -1 : 1; return { ...t, done }; });
  return delta ? { ...d, todos, openTodos: Math.max(0, d.openTodos + delta) } : d;
}

/* ---------------- suggestions ---------------- */

export type SuggestionView =
  | { kind: "existing"; sessionId: string; workspaceId: string; name: string; emoji: string | null }
  | { kind: "new"; sessionId: string; name: string; emoji: string | null; related: number };
/** What the in-chat banner shows for a suggestion, or null (nothing usable). */
export function suggestionView(s: WorkspaceSuggestion | null | undefined): SuggestionView | null {
  if (!s) return null;
  if (s.workspace) return { kind: "existing", sessionId: s.sessionId, workspaceId: s.workspace.id, name: s.workspace.name, emoji: s.workspace.emoji };
  if (s.newName?.trim()) return { kind: "new", sessionId: s.sessionId, name: s.newName.trim(), emoji: s.newEmoji, related: s.relatedSessionIds.length };
  return null;
}

/** Whether a chat may get a workspace suggestion at all: never when it already belongs to a workspace (`workspace`: what the
 *  client knows, from events or the session row) or to a project (`projectChats`: the session ids of every project's chats). */
export function canSuggestWorkspace(sessionId: string | null, workspace: SessionWorkspace | null | undefined, projectChats: Iterable<string>): boolean {
  if (!sessionId || workspace) return false;
  for (const id of projectChats) if (id === sessionId) return false;
  return true;
}

/** True when a `session.workspace` frame is an automatic move the user should be able to undo (toast "Added to … · Undo"). */
export function isAutoAssign(prev: SessionWorkspace | null | undefined, next: SessionWorkspace | null | undefined): boolean {
  return !!next && next.addedBy !== "user" && prev?.id !== next.id;
}

/* ---------------- new workspace form ---------------- */

export interface WorkspaceDraft { name: string; emoji: string | null; color: string | null; kind: WorkspaceKind; goal: string }
export const blankDraft = (name = ""): WorkspaceDraft => ({ name, emoji: KIND_EMOJI.general, color: WORKSPACE_COLORS[0], kind: "general", goal: "" });
/** The draft with a new kind: the emoji follows the kind while the user has not picked one of their own. */
export function withKind(d: WorkspaceDraft, kind: WorkspaceKind): WorkspaceDraft {
  const auto = !d.emoji || Object.values(KIND_EMOJI).includes(d.emoji);
  return { ...d, kind, emoji: auto ? KIND_EMOJI[kind] : d.emoji };
}
export function draftValid(d: WorkspaceDraft): boolean {
  const n = d.name.trim();
  return n.length >= 1 && n.length <= NAME_MAX && d.goal.length <= GOAL_MAX;
}

/** Collapsed state of the sidebar section, per viewer. */
export const sectionPrefsKey = (userId: string) => `vixi:workspaces:collapsed:${userId}`;
