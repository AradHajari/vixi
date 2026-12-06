// Typed mocks for the software factory UI (harness, tests, and tests).
import type { ChatRow, Delegation, GitApi, GitBranch, GitCommit, GitFile, GitStash, GitStatus, ModelChoice, Project, PullRequest, TreeEntry, UsageEntry } from "./types";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const policy = (a: Project["agentPolicy"]["defaultAgent"] = "hermes") => ({ allow: null, defaultAgent: a, defaultModel: null });
const repo = (pid: string, name: string, extra: Partial<Project["repos"][0]> = {}) => ({ id: `${pid}-r1`, projectId: pid, path: `/Users/sam/dev/${name}`, name, kind: "folder" as const, remoteUrl: null, defaultBranch: "main", vcs: "git" as const, position: 0, ...extra });
const proj = (id: string, name: string, over: Partial<Project> = {}): Project => ({ id, name, emoji: null, color: null, computerId: "mac", status: "ready", statusDetail: null, agentPolicy: policy(), memoryVersion: 3, pinned: false, archivedAt: null, lastActiveAt: ago(2), createdAt: ago(9999), updatedAt: ago(2), repos: [repo(id, name)], chatCount: 3, ...over });

export const PROJECTS: Project[] = [
  proj("p1", "shopify-page-builder", { pinned: true, agentPolicy: { allow: ["hermes", "claude-code", "codex"], defaultAgent: "claude-code", defaultModel: "gemini-4-carbon-4" }, repos: [repo("p1", "page-builder"), { ...repo("p1", "hermes-agent"), id: "p1-r2", position: 1 }] }),
  proj("p2", "vixi-root", { lastActiveAt: ago(46), repos: [repo("p2", "vixi-root", { kind: "github", remoteUrl: "https://github.com/arad/vixi" })] }),
  proj("p3", "notes-analysis", { lastActiveAt: ago(660), repos: [repo("p3", "notes-analysis", { vcs: "none" })], computerId: null, chatCount: 1 }),
  proj("p4", "acme/widgets", { status: "cloning", lastActiveAt: ago(0), chatCount: 0 }),
];
export const PROJECT_ERROR: Project = proj("p5", "private-repo", { status: "error", statusDetail: "GitHub says you do not have access. Connect GitHub again to retry.", chatCount: 0 });

const chat = (sid: string, pid: string, title: string, mode: "worktree" | "shared" | "scratch", branch: string | null, min: number) => ({ sessionId: sid, projectId: pid, repoId: `${pid}-r1`, mode, worktreePath: branch ? `/wt/${sid}` : null, worktreeBranch: branch, baseBranch: branch ? "main" : null, title, lastActive: ago(min), addedAt: ago(min + 30) });
export const CHATS: Record<string, ChatRow[]> = {
  p1: [
    { chat: chat("c1", "p1", "Required Store Permissions", "worktree", "lane/permissions", 60), state: "done", agents: ["claude-code"], subtitle: "Added the scope check and its test", computerOnline: true, dirty: 0 },
    { chat: chat("c2", "p1", "AI product search", "worktree", "lane/search", 1), state: "working", agents: ["claude-code", "codex"], subtitle: "Splitting the search tool across two worktrees", computerOnline: true, dirty: 7 },
    { chat: chat("c3", "p1", "App scope permissions", "shared", null, 56), state: "waiting", agents: ["hermes"], subtitle: "Needs your approval to run the migration", computerOnline: true, dirty: 2 },
    { chat: chat("c3b", "p1", "Old spike", "shared", null, 5000), state: "sleeping", agents: ["codex"], subtitle: "Compared two indexing options", computerOnline: false },
  ],
  p2: [
    { chat: chat("c4", "p2", "HANDOFF-BENCHMARKS.md edit", "shared", null, 2), state: "done", agents: ["claude-code"], subtitle: "Trimmed the benchmark handoff to six checks", computerOnline: true },
    { chat: chat("c5", "p2", "Soft launch notes", "shared", null, 3), state: "working", agents: ["hermes", "claude-code"], subtitle: "Reading the ship ledger", computerOnline: true },
  ],
  p3: [{ chat: chat("c6", "p3", "Q3 notes pivot", "scratch", null, 660), state: "idle", agents: ["hermes"], subtitle: "Plotted notes per week", computerOnline: false }],
  p4: [], p5: [],
};

export const GIT_FILES: GitFile[] = [
  { path: "src/search/tool.ts", change: "modified", staged: true, unstaged: true, additions: 38, deletions: 6 },
  { path: "src/search/index.ts", change: "modified", staged: true, unstaged: false, additions: 4, deletions: 1 },
  { path: "src/search/ranking.py", change: "added", staged: true, unstaged: false, additions: 22, deletions: 0 },
  { path: "tests/search.test.ts", change: "modified", staged: false, unstaged: true, additions: 17, deletions: 3 },
  { path: "docs/old-notes.md", change: "deleted", staged: false, unstaged: true, additions: 0, deletions: 31 },
  { path: "scratch.log", change: "untracked", staged: false, unstaged: true, additions: 0, deletions: 0 },
];
export const GIT_STATUS: GitStatus = { branch: "lane/search", upstream: "origin/lane/search", ahead: 2, behind: 1, files: GIT_FILES, detached: false, operation: null, conflicts: 0 };
export const GIT_BRANCHES: GitBranch[] = [
  { name: "lane/search", current: true, remote: false, ahead: 2, behind: 1, lastCommit: "Add ranking" },
  { name: "main", current: false, remote: false, ahead: 0, behind: 4, lastCommit: "Merge lane/permissions" },
  { name: "lane/permissions", current: false, remote: false, ahead: 0, behind: 0, lastCommit: "Scope check", worktreeOf: "c1" },
  { name: "origin/feat/ui", current: false, remote: true, ahead: 0, behind: 0 },
];
export const GIT_STASHES: GitStash[] = [{ id: "stash@{0}", message: "WIP on lane/search: before rebase", at: ago(240), files: 3 }];
export const GIT_LOG: GitCommit[] = [
  { sha: "a1b2c3d", subject: "Add ranking and a score cut-off", author: "Claude Code", at: ago(8) },
  { sha: "e4f5a6b", subject: "Search tool takes keywords and price filters", author: "Sam", at: ago(95) },
  { sha: "9c8d7e6", subject: "Merge lane/permissions", author: "Sam", at: ago(600) },
];
export const PR: PullRequest = { number: 214, title: "Add product search tool", url: "https://github.com/acme/widgets/pull/214", state: "open", checks: "pending", branch: "lane/search", base: "main" };

export const MODELS: ModelChoice[] = [
  { id: "hermes:vixi-fast", label: "Vixi Fast", agent: "hermes", paidBy: "vixi", account: "Vixi plan", cost: "Included", available: true },
  { id: "hermes:vixi-deep", label: "Vixi Deep", agent: "hermes", paidBy: "vixi", account: "Vixi plan", cost: "About 3 x Fast", available: true },
  { id: "claude-code:sonnet", label: "Claude Code, Sonnet", agent: "claude-code", paidBy: "subscription", account: "Your Claude Max plan", cost: "Your subscription", available: true },
  { id: "codex:gpt", label: "Codex", agent: "codex", paidBy: "subscription", account: "Your ChatGPT plan", cost: "Your subscription", available: true },
  { id: "opencode:byok", label: "OpenCode, your key", agent: "opencode", paidBy: "key", account: "Your API key", cost: "Billed by your provider", available: true },
  { id: "cursor:auto", label: "Cursor", agent: "cursor", paidBy: "subscription", account: "Not connected", cost: null, available: false, note: "Connect in Settings" },
];
export const USAGE: UsageEntry[] = [
  { agent: "claude-code", name: "Claude Code", plan: "Max", reported: true, windows: [{ label: "5 h", usedPct: 77, resetsAt: new Date(Date.now() + 3 * 3600e3 + 5 * 60e3).toISOString() }, { label: "Week", usedPct: 41, resetsAt: new Date(Date.now() + 5 * 86400e3).toISOString() }] },
  { agent: "codex", name: "Codex", plan: "Plus", reported: true, windows: [{ label: "5 h", usedPct: 37, resetsAt: new Date(Date.now() + 86400e3).toISOString() }] },
  { agent: "cursor", name: "Cursor", reported: false, windows: [] },
  { agent: "vixi", name: "Vixi", plan: "Pro", reported: true, windows: [{ label: "Month", usedPct: 12, resetsAt: new Date(Date.now() + 12 * 86400e3).toISOString() }] },
];
export const DELEGATIONS: Delegation[] = [
  { id: "d1", agent: "claude-code", task: "Refactor the ranking module to take a score cut-off", why: "Deep multi-file refactor: Claude Code is strongest here", worktree: "wt/rank", branch: "lane/rank", status: "running", cost: "$0.42 so far", result: null },
  { id: "d2", agent: "codex", task: "Add tests for the price filter", why: "Small, fast patch: Codex is quickest", worktree: "wt/tests", branch: "lane/tests", status: "done", cost: "$0.11", result: "6 tests added, all passing", files: 2 },
  { id: "d3", agent: "opencode", task: "Update the README usage section", why: "Cheap edit on your own key", worktree: null, branch: null, status: "failed", cost: "$0.01", result: "The key was rejected. Check it in Settings." },
];

export const TREE: Record<string, TreeEntry[]> = {
  "": [{ name: "src", path: "src", dir: true }, { name: "tests", path: "tests", dir: true }, { name: "docs", path: "docs", dir: true }, { name: "package.json", path: "package.json", dir: false }, { name: "README.md", path: "README.md", dir: false, change: "modified" }],
  src: [{ name: "search", path: "src/search", dir: true, change: "modified" }, { name: "main.ts", path: "src/main.ts", dir: false }],
  "src/search": [{ name: "tool.ts", path: "src/search/tool.ts", dir: false, change: "modified" }, { name: "index.ts", path: "src/search/index.ts", dir: false, change: "modified" }, { name: "ranking.py", path: "src/search/ranking.py", dir: false, change: "added" }],
  tests: [{ name: "search.test.ts", path: "tests/search.test.ts", dir: false, change: "modified" }],
  docs: [{ name: "old-notes.md", path: "docs/old-notes.md", dir: false, change: "deleted" }],
};

export const SAMPLE_DIFF = `diff --git a/src/search/tool.ts b/src/search/tool.ts
index 3f2a1b0..8c9d4e2 100644
--- a/src/search/tool.ts
+++ b/src/search/tool.ts
@@ -1,18 +1,24 @@
 import { z } from "zod";
 import { rank } from "./ranking";
 import type { Product } from "../types";

 // The search tool the agent calls: keywords and filters in, grounded products out.
 const Input = z.object({
   keywords: z.string(),
-  max_price: z.number().optional(),
+  max_price: z.number().positive().optional(),
+  min_price: z.number().nonnegative().optional(),
+  in_stock_only: z.boolean().default(false),
 });

 export async function searchProducts(raw: unknown, catalog: Product[]): Promise<Product[]> {
   const q = Input.parse(raw);
-  return catalog.filter((p) => p.title.includes(q.keywords));
+  const hits = catalog.filter((p) => !q.in_stock_only || p.available);
+  return rank(hits, q.keywords).slice(0, 15);
 }
 
 export const tool = { name: "search_products", input: Input, run: searchProducts };
 export const version = 2;
 export const owner = "search";
 export const notes = "see docs";
@@ -60,6 +66,7 @@ export function describe(p: Product): string {
   const price = p.priceRange.min.toFixed(2);
   const label = p.title.trim();
+  const stock = p.available ? "in stock" : "sold out";
   return \`\${label} (\${price})\`;
 }
diff --git a/src/search/ranking.py b/src/search/ranking.py
new file mode 100644
--- /dev/null
+++ b/src/search/ranking.py
@@ -0,0 +1,9 @@
+import math
+
+def score(title: str, keywords: str) -> float:
+    """Higher is a better match."""
+    words = keywords.lower().split()
+    hits = sum(1 for w in words if w in title.lower())
+    return hits / max(len(words), 1)
+
+CUTOFF = math.floor(0.4 * 100) / 100
diff --git a/docs/old-notes.md b/docs/old-notes.md
deleted file mode 100644
--- a/docs/old-notes.md
+++ /dev/null
@@ -1,3 +0,0 @@
-# Old notes
-Nothing here is true anymore.
-Delete me.
`;

/** A large diff for the speed budget: `files` files of ~`perFile` changed lines each. */
export function bigDiff(files: number, perFile = 120): string {
  const out: string[] = [];
  for (let f = 0; f < files; f++) {
    out.push(`diff --git a/src/mod${f}.ts b/src/mod${f}.ts`, "index 1..2 100644", `--- a/src/mod${f}.ts`, `+++ b/src/mod${f}.ts`, `@@ -1,${perFile + 10} +1,${perFile + 10} @@`);
    for (let i = 0; i < 5; i++) out.push(` const ctx${i} = ${i};`);
    for (let i = 0; i < perFile; i++) out.push(`-export function old${i}(a: number) { return a + ${i}; } // before`, `+export function next${i}(a: number, b = ${i}) { return a * b + "${f}".length; } // after`);
    for (let i = 0; i < 5; i++) out.push(` const tail${i} = ${i};`);
  }
  return out.join("\n") + "\n";
}

const wait = <T,>(v: T, ms = 120) => new Promise<T>((r) => setTimeout(() => r(v), ms));
/** An in-memory GitApi: stage/commit/branch change the mock state, so the panel can be driven end to end without a repo. */
export function createMockGit(): GitApi & { state: GitStatus } {
  const state: GitStatus = JSON.parse(JSON.stringify(GIT_STATUS));
  const log: GitCommit[] = [...GIT_LOG];
  const api: GitApi & { state: GitStatus } = {
    state,
    status: () => wait(JSON.parse(JSON.stringify(state)), 60),
    diff: (_r, path) => wait(path ? SAMPLE_DIFF : SAMPLE_DIFF),
    stage: (_r, paths) => { for (const f of state.files) if (paths.includes(f.path)) { f.staged = true; f.unstaged = false; } return wait(undefined, 40); },
    unstage: (_r, paths) => { for (const f of state.files) if (paths.includes(f.path)) { f.staged = false; f.unstaged = true; } return wait(undefined, 40); },
    discard: (_r, paths) => { state.files = state.files.filter((f) => !paths.includes(f.path)); return wait(undefined, 40); },
    commit: (_r, message) => { const c = { sha: Math.random().toString(16).slice(2, 9), subject: message.split("\n")[0], author: "Sam", at: new Date().toISOString() }; log.unshift(c); state.files = state.files.filter((f) => !f.staged || f.unstaged).map((f) => (f.staged ? { ...f, staged: false } : f)); state.ahead += 1; return wait(c); },
    suggestMessage: () => wait("Add search tool filters and ranking cut-off\n\nTake price and stock filters, rank hits by keyword score, return at most 15.", 500),
    branches: () => wait(GIT_BRANCHES, 60),
    checkout: (_r, b, o) => { state.branch = b; void o; return wait(undefined, 60); },
    deleteBranch: () => wait(undefined, 40),
    push: () => { state.ahead = 0; return wait(undefined, 400); },
    pull: () => { state.behind = 0; return wait(undefined, 400); },
    merge: () => wait(undefined, 200), rebase: () => wait(undefined, 200), abort: () => wait(undefined, 50),
    stashes: () => wait(GIT_STASHES, 40),
    stash: () => { state.files = []; return wait(undefined, 80); },
    stashApply: () => wait(undefined, 80),
    log: () => wait(log, 60),
    pullRequest: () => wait(PR, 80),
    createPullRequest: (_r, req) => wait({ ...PR, title: req.title, state: req.draft ? "draft" : "open" }, 300),
    tree: (_r, dir) => wait(TREE[dir] ?? [], 30),
    readFile: () => wait("// file", 30),
  };
  return api;
}
