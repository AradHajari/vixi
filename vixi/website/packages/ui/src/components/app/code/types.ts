// Software factory UI: the data shapes the Projects, Git and coding panels render.
// Project, ProjectRepo, ProjectChat and AgentPolicy mirror the contract (qa-archive/software-factory/FACTORY-API.md v1).
// Git, usage and token shapes are what the sidecar ops `projects.git.*` (docs/proposals/FACTORY-DECISIONS.md) and Lanes G/H return.

export type AgentId = "hermes" | "claude-code" | "codex" | "opencode" | "cursor" | "antigravity" | "gemini" | "acp";
export const AGENT_IDS: AgentId[] = ["hermes", "claude-code", "codex", "opencode", "cursor", "antigravity", "gemini", "acp"];

export interface AgentPolicy { allow: AgentId[] | null; defaultAgent: AgentId; defaultModel: string | null }
export interface ProjectRepo {
  id: string; projectId: string; path: string; name: string; kind: "folder" | "github";
  remoteUrl: string | null; defaultBranch: string | null; vcs: "git" | "none"; position: number;
}
export interface Project {
  id: string; name: string; emoji: string | null; color: string | null; computerId: string | null;
  status: "ready" | "cloning" | "error"; statusDetail: string | null; agentPolicy: AgentPolicy; memoryVersion: number;
  pinned: boolean; archivedAt: string | null; lastActiveAt: string; createdAt: string; updatedAt: string;
  repos: ProjectRepo[]; chatCount?: number;
}
export type ChatWorkMode = "worktree" | "shared" | "scratch";
export interface ProjectChat {
  sessionId: string; projectId: string; repoId: string | null; mode: ChatWorkMode;
  worktreePath: string | null; worktreeBranch: string | null; baseBranch: string | null;
  title: string | null; lastActive: string | null; addedAt: string;
}

/** A chat row in the sidebar: the contract's chat plus the live facts the sidebar shows. */
export type RunState = "working" | "waiting" | "idle" | "sleeping" | "done" | "error";
export interface ChatRow {
  chat: ProjectChat;
  state: RunState;
  agents: AgentId[];            // agents used or running in this chat
  subtitle: string | null;      // one line: the last task
  computerOnline: boolean;      // the plug icon: the computer this chat runs on is reachable
  dirty?: number;
}

/* ---------------- git ---------------- */
export type FileChange = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";
export interface GitFile { path: string; oldPath?: string; change: FileChange; staged: boolean; unstaged: boolean; additions: number; deletions: number; binary?: boolean }
export interface GitBranch { name: string; current: boolean; remote: boolean; ahead: number; behind: number; lastCommit?: string; worktreeOf?: string | null }
export interface GitStash { id: string; message: string; at: string; files: number }
export interface GitStatus { branch: string; upstream: string | null; ahead: number; behind: number; files: GitFile[]; detached: boolean; operation: "merge" | "rebase" | null; conflicts: number }
export interface GitCommit { sha: string; subject: string; author: string; at: string }
export interface PullRequest { number: number; title: string; url: string; state: "open" | "merged" | "closed" | "draft"; checks: "pass" | "fail" | "pending" | "none"; branch: string; base: string }

/** What the git panel calls. Real implementations go through the sidecar (`projects.git.*`) for a paired computer or the cloud one. */
export interface GitApi {
  status(repoId: string, signal?: AbortSignal): Promise<GitStatus>;
  diff(repoId: string, path: string, opts: { staged: boolean }): Promise<string>;
  stage(repoId: string, paths: string[], opts?: { hunks?: number[] }): Promise<void>;
  unstage(repoId: string, paths: string[], opts?: { hunks?: number[] }): Promise<void>;
  discard(repoId: string, paths: string[]): Promise<void>;
  commit(repoId: string, message: string): Promise<GitCommit>;
  suggestMessage(repoId: string): Promise<string>;
  branches(repoId: string): Promise<GitBranch[]>;
  checkout(repoId: string, branch: string, opts?: { create?: boolean; from?: string }): Promise<void>;
  deleteBranch(repoId: string, branch: string, opts?: { force?: boolean }): Promise<void>;
  push(repoId: string, opts?: { force?: boolean; setUpstream?: boolean }): Promise<void>;
  pull(repoId: string, opts?: { rebase?: boolean }): Promise<void>;
  merge(repoId: string, branch: string): Promise<void>;
  rebase(repoId: string, onto: string): Promise<void>;
  abort(repoId: string): Promise<void>;
  stashes(repoId: string): Promise<GitStash[]>;
  stash(repoId: string, message?: string): Promise<void>;
  stashApply(repoId: string, id: string, opts?: { drop?: boolean }): Promise<void>;
  log(repoId: string, limit?: number): Promise<GitCommit[]>;
  pullRequest(repoId: string): Promise<PullRequest | null>;
  createPullRequest(repoId: string, req: { title: string; body: string; draft?: boolean }): Promise<PullRequest>;
  tree(repoId: string, dir: string): Promise<TreeEntry[]>;
  readFile(repoId: string, path: string): Promise<string>;
  /** One hunk (or more) as a patch: `git apply --cached [--reverse]`; `cached: false` edits the working tree (revert a hunk). */
  applyPatch?(repoId: string, patch: string, opts?: { reverse?: boolean; cached?: boolean }): Promise<void>;
}
export interface TreeEntry { name: string; path: string; dir: boolean; change?: FileChange }

/* ---------------- usage and context (Lanes G and H supply the numbers) ---------------- */
export interface TokenMeterData {
  used: number; limit: number; cached?: number;
  pinned?: number;                // tokens in pinned facts, never compacted
  compactedAt?: string | null; dropped?: string | null;   // the visible summary of what auto-compaction dropped
}
export interface UsageWindow { label: string; usedPct: number | null; resetsAt: string | null }
export interface UsageEntry { agent: AgentId | "vixi" | "byok"; name: string; plan?: string | null; windows: UsageWindow[]; reported: boolean }

/* ---------------- agent + model picker ---------------- */
export interface ModelChoice { id: string; label: string; agent: AgentId; paidBy: "vixi" | "subscription" | "key"; account: string; cost: string | null; available: boolean; note?: string; isDefault?: boolean }

/* ---------------- delegation ---------------- */
export interface Delegation {
  id: string; agent: AgentId; task: string; why: string; worktree: string | null; branch: string | null;
  status: "queued" | "running" | "waiting" | "done" | "failed" | "merged"; cost: string | null; result: string | null; files?: number;
}
export type ToolVisibility = "default" | "hide-successful" | "hide-all" | "zen";

/** "Allow for project": a pattern the person approved once for a project's coding agents (services/control project_approvals). */
export interface ProjectApproval { id: string; agent: AgentId; kind: "command" | "edit" | "read" | "search"; pattern: string; pathScope: string | null; createdBy: "user" | "agent"; createdAt: string }
