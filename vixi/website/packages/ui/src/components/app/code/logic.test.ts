import { describe, expect, it } from "vitest";
import { ageLabel, failText, filterProjects, fuzzy, pasteBecomesChip, pasteKind, sortChats, stepVisible, tokenLevel } from "./logic";
import { buildRows, foldKey, foldRanges, hunkPatch, pairLines, parseDiff, splitHighlighted } from "./diff-core";
import type { ChatRow, Project } from "./types";

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,12 +1,13 @@
 l1
 l2
 l3
 l4
 l5
 l6
 l7
 l8
 l9
-old
+new
+extra
 l11
@@ -40,2 +41,2 @@ fn
-x
+y
 z
diff --git a/new.txt b/new.txt
new file mode 100644
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+a
+b
`;

describe("diff-core", () => {
  const files = parseDiff(DIFF);
  it("parses files, hunks, counts and line numbers", () => {
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([["src/a.ts", "modified", 3, 2], ["new.txt", "added", 2, 0]]);
    expect(files[0].hunks).toHaveLength(2);
    expect(files[0].hunks[0].lines.find((l) => l.kind === "add")).toMatchObject({ newNo: 10, oldNo: null });
  });
  it("folds long unchanged runs but keeps 3 lines of context", () => {
    const r = foldRanges(files[0].hunks[0].lines);
    expect(r).toEqual([[0, 6]]);
  });
  it("pairs deletions with following additions for split view", () => {
    expect(pairLines(files[0].hunks[1].lines)).toEqual([{ l: 0, r: 1 }, { l: 2, r: 2 }]);
    const p = pairLines([{ kind: "del", text: "a", oldNo: 1, newNo: null }, { kind: "del", text: "b", oldNo: 2, newNo: null }, { kind: "add", text: "c", oldNo: null, newNo: 1 }]);
    expect(p).toEqual([{ l: 0, r: 2 }, { l: 1, r: null }]);
  });
  it("builds fewer rows when folded and more once opened", () => {
    const base = { mode: "unified" as const, opened: new Set<string>(), collapsedFiles: new Set<number>() };
    const folded = buildRows(files, base);
    const opened = buildRows(files, { ...base, opened: new Set([foldKey(0, 0, 0)]) });
    expect(folded.some((r) => r.t === "fold")).toBe(true);
    expect(opened.length).toBeGreaterThan(folded.length);
    expect(buildRows(files, { ...base, collapsedFiles: new Set([0, 1]) }).every((r) => r.t === "file")).toBe(true);
  });
  it("makes an applyable single-hunk patch", () => {
    const p = hunkPatch(files[0], 1);
    expect(p.startsWith("diff --git a/src/a.ts b/src/a.ts")).toBe(true);
    expect(p).toContain("@@ -40,2 +41,2 @@ fn\n-x\n+y\n z\n");
    expect(p).not.toContain("old");
  });
  it("splits highlighted html into balanced lines", () => {
    expect(splitHighlighted('<span class="c">a\nb</span>c')).toEqual(['<span class="c">a</span>', '<span class="c">b</span>c']);
  });
});

describe("logic", () => {
  it("ages like Orca", () => {
    const now = Date.parse("2026-11-23T12:00:00Z");
    expect(ageLabel("2026-11-23T11:59:50Z", now)).toBe("now");
    expect(ageLabel("2026-11-23T11:14:00Z", now)).toBe("46m");
    expect(ageLabel("2026-11-23T01:00:00Z", now)).toBe("11h");
    expect(ageLabel("2026-11-20T12:00:00Z", now)).toBe("3d");
  });
  it("fuzzy matches in order and prefers word starts", () => {
    expect(fuzzy("zz", "abc")).toBeNull();
    expect(fuzzy("gp", "git panel")!.score).toBeLessThan(fuzzy("gp", "xxgxxp")!.score);
  });
  it("turns big pastes into chips", () => {
    expect(pasteBecomesChip("short")).toBe(false);
    expect(pasteBecomesChip("x".repeat(33 * 1024))).toBe(true);
    expect(pasteBecomesChip("a\n".repeat(500))).toBe(true);
    expect(pasteKind("Traceback (most recent call last):\n  File \"a.py\", line 3")).toBe("stack");
    expect(pasteKind("2026-11-23T10:00:00 INFO boot")).toBe("log");
  });
  it("token levels", () => { expect(tokenLevel({ used: 50, limit: 100 })).toBe("ok"); expect(tokenLevel({ used: 85, limit: 100 })).toBe("warn"); expect(tokenLevel({ used: 99, limit: 100 })).toBe("full"); });
  it("tool visibility modes", () => {
    const ok = { status: "ok", kind: "tool" } as const, bad = { status: "failed", kind: "tool" } as const;
    expect(stepVisible("default", ok)).toBe(true); expect(stepVisible("hide-successful", ok)).toBe(false); expect(stepVisible("hide-successful", bad)).toBe(true);
    expect(stepVisible("zen", bad)).toBe(true); expect(stepVisible("zen", { status: "ok", kind: "message" })).toBe(true); expect(stepVisible("zen", ok)).toBe(false);
  });
  it("sorts waiting first and filters", () => {
    const row = (state: ChatRow["state"], t: string, at: string): ChatRow => ({ chat: { sessionId: t, projectId: "p", repoId: null, mode: "shared", worktreePath: null, worktreeBranch: null, baseBranch: null, title: t, lastActive: at, addedAt: at }, state, agents: [], subtitle: null, computerOnline: true });
    const s = sortChats([row("idle", "a", "2026-01-02T00:00:00Z"), row("waiting", "b", "2026-01-01T00:00:00Z"), row("working", "c", "2026-01-03T00:00:00Z")]);
    expect(s.map((r) => r.chat.title)).toEqual(["b", "c", "a"]);
    const projects = [{ id: "p", name: "alpha" }, { id: "q", name: "beta" }] as Project[];
    expect(filterProjects(projects, { q: [row("idle", "needle task", "2026-01-01T00:00:00Z")] }, "needle").map((p) => p.id)).toEqual(["q"]);
  });
});

import { classifyAddInput, cloneTarget, samePath, tildePath, validName } from "./logic";
describe("classifyAddInput", () => {
  it("empty and paths", () => {
    expect(classifyAddInput("  ").kind).toBe("empty");
    expect(classifyAddInput("~/dev/app/")).toEqual({ kind: "path", path: "~/dev/app" });
    expect(classifyAddInput("/Users/sam/dev app")).toEqual({ kind: "path", path: "/Users/sam/dev app" });
    expect(classifyAddInput("C:\\Users\\sam\\app")).toEqual({ kind: "path", path: "C:\\Users\\sam\\app" });
    expect(classifyAddInput("~")).toEqual({ kind: "path", path: "~" });
    expect(classifyAddInput("file:///Users/sam/My%20App/")).toEqual({ kind: "path", path: "/Users/sam/My App" });
    expect(classifyAddInput("./relative").kind).toBe("invalid");
  });
  it("github urls, ssh and shorthand", () => {
    const g = { kind: "github", url: "https://github.com/acme/app", owner: "acme", name: "app" };
    expect(classifyAddInput("https://github.com/acme/app")).toMatchObject({ ...g, source: "url" });
    expect(classifyAddInput("github.com/acme/app.git")).toMatchObject({ ...g, source: "url" });
    expect(classifyAddInput("https://github.com/acme/app/tree/main/src")).toMatchObject(g);
    expect(classifyAddInput("git@github.com:acme/app.git")).toMatchObject({ ...g, source: "ssh" });
    expect(classifyAddInput("ssh://git@github.com/acme/app.git")).toMatchObject({ ...g, source: "ssh" });
    expect(classifyAddInput("acme/app")).toMatchObject({ ...g, source: "shorthand" });
  });
  it("other hosts and junk are never a dead end", () => {
    expect(classifyAddInput("https://gitlab.com/acme/app")).toEqual({ kind: "other-host", host: "gitlab.com" });
    expect(classifyAddInput("git@bitbucket.org:acme/app.git")).toEqual({ kind: "other-host", host: "bitbucket.org" });
    expect(classifyAddInput("hello world").kind).toBe("invalid");
    expect(classifyAddInput("app").kind).toBe("invalid");
  });
});
describe("add helpers", () => {
  it("targets, tilde, names", () => {
    expect(cloneTarget("~/dev/", "app")).toBe("~/dev/app");
    expect(tildePath("/Users/sam/dev/app", "/Users/sam")).toBe("~/dev/app");
    expect(tildePath("/opt/x", "/Users/sam")).toBe("/opt/x");
    expect(samePath("~/dev/app", "/Users/sam/dev/app/", "/Users/sam")).toBe(true);
    expect(validName("my app")).toBe(true);
    for (const b of ["", "a/b", "..", " x", "a:b"]) expect(validName(b)).toBe(false);
  });
});

import { currentChoiceId, projectHost } from "./logic";
describe("project home helpers", () => {
  const ch = (id: string, agent: string, isDefault = false) => ({ id, agent, label: id, paidBy: "vixi", account: "", cost: null, available: true, isDefault }) as never;
  const choices = [ch("vixi:smart", "hermes"), ch("vixi:fast", "hermes", true), ch("claude-code:opus", "claude-code")];
  it("defaults the model to the account default (Fast), not the first option", () => {
    expect(currentChoiceId(choices, "hermes", null)).toBe("vixi:fast");
    expect(currentChoiceId(choices, "hermes", "smart")).toBe("vixi:smart");
    expect(currentChoiceId(choices, "claude-code", null)).toBe("claude-code:opus");
  });
  it("names the computer the repo lives on; cloud only for computerId cloud", () => {
    const cs = [{ id: "d1", name: "Mac-742.lan" }];
    expect(projectHost("cloud", cs, null)).toEqual({ cloud: true, name: null });
    expect(projectHost("d1", cs, null)).toEqual({ cloud: false, name: "Mac-742.lan" });
    expect(projectHost(null, cs, { id: "d1", name: "Mac-742.lan" })).toEqual({ cloud: false, name: "Mac-742.lan" });
    expect(projectHost("zz", cs, null)).toEqual({ cloud: false, name: null });
  });
});

describe("failText: a failed call to the computer, in words", () => {
  const own = { offline: "OFFLINE", noComputer: "NO COMPUTER" };
  const err = (code: string, message: string) => Object.assign(new Error(message), { code });
  it("uses the app's own line where the client only has its English default", () => {
    expect(failText(err("offline", "This computer is not reachable right now."), "FALLBACK", own)).toBe("OFFLINE");
    expect(failText(err("no_computer", "No computer is connected."), "FALLBACK", own)).toBe("NO COMPUTER");
    expect(failText(err("error", "Failed to fetch"), "FALLBACK", own)).toBe("FALLBACK");
    expect(failText(err("error", "That did not work."), "FALLBACK", own)).toBe("FALLBACK");
    expect(failText(err("run_failed", "The coding agent could not start."), "FALLBACK", own)).toBe("FALLBACK");
    expect(failText(err("unknown_repo", "This repo is not part of the project."), "FALLBACK", own)).toBe("FALLBACK");
    expect(failText("boom", "FALLBACK", own)).toBe("FALLBACK");
    expect(failText(null, "FALLBACK", own)).toBe("FALLBACK");
  });
  it("keeps what the computer itself said", () => {
    expect(failText(err("op_failed", "error: patch does not apply"), "FALLBACK", own)).toBe("error: patch does not apply");
    expect(failText(err("run_failed", "claude is not installed"), "FALLBACK", own)).toBe("claude is not installed");
  });
});
