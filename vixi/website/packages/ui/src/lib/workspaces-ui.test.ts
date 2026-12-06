import { describe, expect, it } from "vitest";
import type { WorkspaceDetail, WorkspaceSummary } from "@hermes/client";
import {
  canSuggestWorkspace,
  clampBrief, groupByWorkspace, isAutoAssign, linesToItems, sortWorkspaces, suggestionView, toggleTodo, upsertWorkspace, withKind, blankDraft,
} from "./workspaces-ui";

const ws = (id: string, o: Partial<WorkspaceSummary> = {}): WorkspaceSummary => ({
  id, name: id.toUpperCase(), emoji: null, color: null, kind: "general", status: "active", goal: "", pinned: false, archived: false,
  sessionCount: 0, openTodos: 0, lastActiveAt: 0, createdAt: 0, todoListId: null, ...o,
});
const ref = (id: string) => ({ id, name: `old-${id}`, emoji: "x", color: null, addedBy: "user" as const });

describe("groupByWorkspace", () => {
  it("groups newest first, pinned groups first, No workspace last, current names win", () => {
    const sessions = [
      { id: "1", last_active: 100, workspace: ref("a") },
      { id: "2", last_active: 300, workspace: null },
      { id: "3", last_active: 200, workspace: ref("b") },
      { id: "4", last_active: 50, workspace: ref("b") },
      { id: "5", last_active: 10, workspace: ref("a") },
    ];
    const g = groupByWorkspace(sessions, [ws("a", { pinned: true, emoji: "📚" }), ws("b")], "No workspace");
    expect(g.map((x) => x.key)).toEqual(["a", "b", "none"]);
    expect(g[0]).toMatchObject({ label: "A", emoji: "📚", pinned: true });
    expect(g[0]!.items.map((s) => s.id)).toEqual(["1", "5"]);
    expect(g[1]!.items.map((s) => s.id)).toEqual(["3", "4"]);
    expect(g[2]).toMatchObject({ label: "No workspace", none: true });
  });
  it("falls back to the row's copy for unknown workspaces", () => {
    const g = groupByWorkspace([{ id: "1", workspace: ref("z") }], null, "None");
    expect(g[0]).toMatchObject({ label: "old-z", emoji: "x" });
  });
});

describe("list helpers", () => {
  it("sorts pinned then recent and drops archived on upsert", () => {
    const l = sortWorkspaces([ws("a", { lastActiveAt: 1 }), ws("b", { lastActiveAt: 5 }), ws("c", { pinned: true })]);
    expect(l.map((x) => x.id)).toEqual(["c", "b", "a"]);
    expect(upsertWorkspace(l, ws("b", { archived: true })).map((x) => x.id)).toEqual(["c", "a"]);
    expect(upsertWorkspace(l, ws("a", { lastActiveAt: 9 })).map((x) => x.id)).toEqual(["c", "a", "b"]);
  });
});

describe("brief", () => {
  it("splits lines, strips bullets, dedupes and applies limits", () => {
    expect(linesToItems("- one\n\n* Two\n1. three\nONE", 10)).toEqual(["one", "Two", "three"]);
    expect(linesToItems(Array.from({ length: 35 }, (_, i) => `d${i}`).join("\n"), 30)).toHaveLength(30);
    const b = clampBrief({ summary: "x".repeat(900), done: [], facts: ["a".repeat(250)] });
    expect(b.summary).toHaveLength(800);
    expect(b.facts[0]).toHaveLength(200);
  });
});

describe("todos + suggestions", () => {
  it("toggles a todo and keeps openTodos in step", () => {
    const d = { ...ws("a", { openTodos: 1 }), brief: { summary: "", done: [], facts: [] }, briefVersion: 1, log: [],
      todos: [{ id: "t", title: "x", done: false, assignee: "me" as const, dueDate: null, sessionId: null }] } satisfies WorkspaceDetail;
    const n = toggleTodo(d, "t", true);
    expect(n.openTodos).toBe(0);
    expect(toggleTodo(n, "t", true)).toBe(n);
  });
  it("reads suggestions and auto moves", () => {
    expect(suggestionView({ sessionId: "s", workspace: { id: "w", name: "Jobs", emoji: null }, newName: null, newEmoji: null, relatedSessionIds: [], confidence: 0.7, createdAt: 0 }))
      .toMatchObject({ kind: "existing", workspaceId: "w" });
    expect(suggestionView({ sessionId: "s", workspace: null, newName: " Quantum ", newEmoji: "⚛️", relatedSessionIds: ["a", "b"], confidence: 0.8, createdAt: 0 }))
      .toMatchObject({ kind: "new", name: "Quantum", related: 2 });
    expect(suggestionView({ sessionId: "s", workspace: null, newName: "", newEmoji: null, relatedSessionIds: [], confidence: 1, createdAt: 0 })).toBeNull();
    expect(isAutoAssign(null, { ...ref("a"), addedBy: "auto" })).toBe(true);
    expect(isAutoAssign(null, ref("a"))).toBe(false);
  });
  it("kind changes the emoji until the user picks one", () => {
    expect(withKind(blankDraft("x"), "jobs").emoji).toBe("💼");
    expect(withKind({ ...blankDraft("x"), emoji: "🧪" }, "jobs").emoji).toBe("🧪");
  });
});

describe("canSuggestWorkspace", () => {
  const ws = { id: "w1", name: "A", emoji: null, color: null, addedBy: "user" } as unknown as Parameters<typeof canSuggestWorkspace>[1];
  it("never for a chat in a workspace or a project, or with no chat", () => {
    expect(canSuggestWorkspace(null, null, [])).toBe(false);
    expect(canSuggestWorkspace("s1", ws, [])).toBe(false);
    expect(canSuggestWorkspace("s1", null, ["s0", "s1"])).toBe(false);
  });
  it("an unfiled chat may get one", () => {
    expect(canSuggestWorkspace("s1", null, ["s2"])).toBe(true);
    expect(canSuggestWorkspace("s1", undefined, [])).toBe(true);
  });
});
