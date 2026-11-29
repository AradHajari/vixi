"use client";
// The software factory in the real app: one provider (projects, chats, the computer bridge), the real GitApi on the sidecar
// ops `projects.git.*` (python/hermes_node projects_git.py), and the helpers the sidebar, the workbench and the chat share.
import { whileLeader, windowChannel } from "../../../lib/leader";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BridgeError, CLOUD_COMPUTER, type CoderEvent, type HermesClient } from "@hermes/client";
import { useApp } from "../app-root";
import { getHost } from "../../../platform/host";
import { resolveOrigin } from "../../../lib/origin";
import type { AgentId, ChatRow, Delegation, GitApi, GitBranch, GitCommit, GitStash, GitStatus, Project, ProjectChat, PullRequest, TreeEntry } from "./types";

const KEY = "vixi:factory-bridge";
type Fx = HermesClient["factory"];

export function loadBridge(): { url: string; token: string } | null {
  try {
    const w = (window as unknown as { __vixiBridge?: { url: string; token: string } }).__vixiBridge;
    if (w?.url && w.token) return w;
    const v = JSON.parse(localStorage.getItem(KEY) || "null") as { url?: string; token?: string } | null;
    return v?.url && v.token ? { url: v.url, token: v.token } : null;
  } catch { return null; }
}
export function saveBridge(cfg: { url: string; token: string } | null): void {
  try { if (cfg) localStorage.setItem(KEY, JSON.stringify(cfg)); else localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}

export const ghRepoOf = (url: string | null): { owner: string; repo: string } | null => {
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url ?? "");
  return m ? { owner: m[1]!, repo: m[2]! } : null;
};

/** The real GitApi: every call is one sidecar op on the connected computer (the path is confined there again). */
export function createRealGit(fx: Fx, pathOf: (repoId: string) => string | null, remoteOf: (repoId: string) => { owner: string; repo: string; base: string } | null, cloudOf: (repoId: string) => boolean = () => false): GitApi {
  const op = async <T,>(repoId: string, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => {
    const repo = pathOf(repoId);
    if (!repo) throw new BridgeError("unknown_repo", "This repo is not part of the project.");
    const cloud = cloudOf(repoId);
    // The cloud computer holds no GitHub login: a push or pull to a GitHub remote carries the person's one-shot credential.
    if (cloud && (name === "push" || name === "pull")) {
      const g = remoteOf(repoId);
      if (g) { const c = await fx.github.credential(`https://github.com/${g.owner}/${g.repo}.git`).catch(() => null); if (c?.authHeader) args = { ...args, authHeader: c.authHeader }; }
    }
    return fx.opOn<T>(cloud, `projects.git.${name}`, { repo, ...args }, signal);
  };
  const cur = async (repoId: string) => (await op<GitStatus>(repoId, "status")).branch;
  return {
    status: (r, signal) => op<GitStatus>(r, "status", {}, signal),
    diff: async (r, path, o) => (await op<{ diff: string }>(r, "diff", { file: path, staged: o.staged })).diff,
    stage: async (r, paths) => { await op(r, "stage", { paths }); },
    unstage: async (r, paths) => { await op(r, "unstage", { paths }); },
    discard: async (r, paths) => { await op(r, "discard", { paths }); },
    commit: (r, message) => op<GitCommit>(r, "commit", { message }),
    suggestMessage: async (r) => (await op<{ text: string }>(r, "suggest")).text,
    branches: async (r) => (await op<{ branches: GitBranch[] }>(r, "branches")).branches,
    checkout: async (r, branch, o) => { await op(r, "checkout", { branch, create: o?.create, from: o?.from }); },
    deleteBranch: async (r, branch, o) => { await op(r, "delete_branch", { branch, force: o?.force }); },
    push: async (r, o) => { await op(r, "push", { force: o?.force, setUpstream: o?.setUpstream }); },
    pull: async (r, o) => { await op(r, "pull", { rebase: o?.rebase }); },
    merge: async (r, branch) => { await op(r, "merge", { branch }); },
    rebase: async (r, onto) => { await op(r, "rebase", { onto }); },
    abort: async (r) => { await op(r, "abort"); },
    stashes: async (r) => (await op<{ stashes: GitStash[] }>(r, "stashes")).stashes,
    stash: async (r, message) => { await op(r, "stash", { message }); },
    stashApply: async (r, id, o) => { await op(r, "stash_apply", { id, drop: o?.drop }); },
    log: async (r, limit) => (await op<{ commits: GitCommit[] }>(r, "log", { limit })).commits,
    tree: async (r, dir) => (await op<{ entries: TreeEntry[] }>(r, "tree", { dir })).entries,
    readFile: async (r, path) => (await op<{ text: string }>(r, "read_file", { file: path })).text,
    applyPatch: async (r, patch, o) => { await op(r, "apply", { patch, reverse: o?.reverse, cached: o?.cached }); },
    // Pull requests go through control (the person's own GitHub connection), never through the computer.
    pullRequest: async (r) => {
      const g = remoteOf(r); if (!g) return null;
      const br = await cur(r); if (!br || br === g.base) return null;
      const { pulls } = await fx.github.pulls(g.owner, g.repo, "all");
      const p = (pulls as Array<{ number: number; title: string; url: string; state: PullRequest["state"]; draft: boolean; head: string; base: string }>).find((x) => x.head === br);
      return p ? { number: p.number, title: p.title, url: p.url, state: p.draft && p.state === "open" ? "draft" : p.state, checks: "none", branch: p.head, base: p.base } : null;
    },
    createPullRequest: async (r, req) => {
      const g = remoteOf(r); if (!g) throw new BridgeError("no_remote", "This repo has no GitHub remote.");
      const br = await cur(r);
      await op(r, "push", { setUpstream: true });
      const { pull } = await fx.github.createPull(g.owner, g.repo, { title: req.title, body: req.body, head: br, base: g.base, draft: req.draft });
      const p = pull as { number: number; title: string; url: string; draft: boolean; head: string; base: string };
      return { number: p.number, title: p.title, url: p.url, state: p.draft ? "draft" : "open", checks: "none", branch: p.head, base: p.base };
    },
  };
}

export interface FactoryState {
  projects: Project[] | null; error: string | null; rows: Record<string, ChatRow[]>;
  computer: boolean;                       // the bridge answers
  refresh: () => Promise<void>;
  git: GitApi;
  repoPath: (repoId: string) => string | null;
  addPath: (path: string, cloud?: boolean) => Promise<Project>;
  /** Adds one more folder / repo to an existing project (a project can hold several). */
  /** One project holding several folders at once (name: the shared parent folder's name when they have one). */
  addPaths: (paths: string[], cloud?: boolean) => Promise<Project>;
  addRepoPath: (projectId: string, path: string, cloud?: boolean) => Promise<Project>;
  removeRepo: (projectId: string, repoId: string) => Promise<Project>;
  /** The control device id of the computer this shell runs beside (desktop app), else undefined: new projects record it as their computer. */
  localComputerId: () => Promise<string | undefined>;
  importGithub: (url: string) => Promise<Project>;
  patchProject: (id: string, patch: Record<string, unknown>) => Promise<Project>;
  connect: (cfg: { url: string; token: string } | null) => void;
  /** Starts a chat in a project: the next chat that is created belongs to it (see usePendingProject). */
  fx: Fx;
}
const Ctx = createContext<FactoryState | null>(null);
export function useFactory(): FactoryState {
  const c = useContext(Ctx);
  if (!c) throw new Error("useFactory outside FactoryProvider");
  return c;
}
export function useFactoryOptional(): FactoryState | null { return useContext(Ctx); }

export function FactoryProvider({ children }: { children: ReactNode }) {
  const { client } = useApp();
  const fx = client.factory;
  const localComputerId = useCallback(async () => { const o = await resolveOrigin(client, getHost()); return o.kind === "node" ? o.deviceId ?? undefined : undefined; }, [client]);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, ChatRow[]>>({});
  const [computer, setComputer] = useState(false);
  const ref = useRef<Project[]>([]);
  ref.current = projects ?? [];

  const refresh = useCallback(async () => {
    try {
      const { projects: ps } = (await fx.projects.list()) as { projects: Project[] };
      setProjects(ps); setError(null);
      const entries = await Promise.all(ps.map(async (p) => {
        const { chats } = (await fx.projects.chats(p.id).catch(() => ({ chats: [] }))) as { chats: ProjectChat[] };
        return [p.id, chats.map((c): ChatRow => ({ chat: c, state: "idle", agents: [p.agentPolicy.defaultAgent as AgentId], subtitle: null, computerOnline: fx.bridged || p.computerId === CLOUD_COMPUTER }))] as const;
      }));
      setRows(Object.fromEntries(entries));
    } catch (e) { setError(e instanceof Error && e.message ? e.message : "Could not load your projects."); setProjects((cur) => cur ?? []); }
  }, [fx]);

  const connect = useCallback((cfg: { url: string; token: string } | null) => {
    fx.setBridge(cfg); saveBridge(cfg);
    void (cfg ? fx.ping() : Promise.resolve(false)).then(setComputer);
  }, [fx]);
  useEffect(() => { void refresh(); }, [refresh]);
  // The computer's loopback bridge (a process the app starts on demand) is only asked for by people who have projects. Everyone else's app never starts it.
  // The desktop app is itself the computer: its bridge is always wanted (a first project needs it to create the folder).
  const wantBridge = (projects?.length ?? 0) > 0 || !!getHost().factoryBridge;
  useEffect(() => {
    if (!wantBridge) return;
    const b = loadBridge();
    if (b) connect(b);
    // Desktop app: the app starts the bridge and hands over URL + token (no hand-configured localStorage). A saved config is
    // only the fallback for the web.
    const fromHost = getHost().factoryBridge;
    if (!fromHost) return;
    // Several windows (desktop): ONE of them asks the host (the leader, a Web Lock shared by every window); it tells the others
    // what it got, so N windows never mean N pollers.
    const ch = windowChannel<{ url: string; token: string } | null>("vixi.factory-bridge", (cfg) => { if (cfg) connect(cfg); });
    const stopLeader = whileLeader("vixi.factory-bridge", async (signal) => {
      const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
      let tries = 0;
      while (!signal.aborted) {
        const h = await fromHost().catch(() => null);
        if (signal.aborted) return;
        if (h) { connect(h); ch.post(h); if (await fx.ping().catch(() => false)) { tries = 0; await sleep(15_000); continue; } }
        tries++;
        await sleep(Math.min(1000 + tries * 500, 5000));
      }
    });
    return () => { stopLeader(); ch.close(); };
  }, [connect, wantBridge, fx]);
  useEffect(() => { const f = () => void refresh(); window.addEventListener(FACTORY_REFRESH, f); return () => window.removeEventListener(FACTORY_REFRESH, f); }, [refresh]);

  const repoPath = useCallback((id: string) => ref.current.flatMap((p) => p.repos).find((r) => r.id === id)?.path ?? null, []);
  const remoteOf = useCallback((id: string) => {
    const r = ref.current.flatMap((p) => p.repos).find((x) => x.id === id);
    const g = ghRepoOf(r?.remoteUrl ?? null);
    return g ? { ...g, base: r?.defaultBranch || "main" } : null;
  }, []);
  const cloudOf = useCallback((id: string) => ref.current.find((p) => p.repos.some((r) => r.id === id))?.computerId === CLOUD_COMPUTER, []);
  const git = useMemo(() => createRealGit(fx, repoPath, remoteOf, cloudOf), [fx, repoPath, remoteOf, cloudOf]);

  const addPath = useCallback(async (path: string, cloud = false) => {
    // What the computer knows about the folder (git or not, the GitHub remote, the branch, the stack summary).
    const d = cloud || fx.bridged ? await fx.opOn<{ vcs: "git" | "none"; branch?: string; remotes?: string[]; memory: string }>(cloud, "projects.detect", { path }).catch(() => null) : null;
    const remote = d?.remotes?.[0]?.split(/\s+/)[1];
    const gh = ghRepoOf(remote ?? null);
    const computerId = cloud ? CLOUD_COMPUTER : await localComputerId();
    const { project } = (await fx.projects.create({ ...(computerId ? { computerId } : {}), repos: [{ path, ...(d ? { vcs: d.vcs } : {}), ...(gh ? { kind: "github", remoteUrl: `https://github.com/${gh.owner}/${gh.repo}`, defaultBranch: d?.branch ?? null } : {}) }] })) as { project: Project };
    // First open: the stack summary becomes the project memory (never over existing text; 409 is fine).
    if (d?.memory) void fx.projects.detectMemory(project.id, d.memory).catch(() => undefined);
    await refresh();
    return project;
  }, [fx, refresh, localComputerId]);
  const addPaths = useCallback(async (paths: string[], cloud = false) => {
    const repos = await Promise.all(paths.map(async (path) => {
      const d = cloud || fx.bridged ? await fx.opOn<{ vcs: "git" | "none"; branch?: string; remotes?: string[] }>(cloud, "projects.detect", { path }).catch(() => null) : null;
      const gh = ghRepoOf(d?.remotes?.[0]?.split(/\s+/)[1] ?? null);
      return { path, ...(d ? { vcs: d.vcs } : {}), ...(gh ? { kind: "github", remoteUrl: `https://github.com/${gh.owner}/${gh.repo}`, defaultBranch: d?.branch ?? null } : {}) };
    }));
    const parents = new Set(paths.map((p) => p.replace(/\/+$/, "").split("/").slice(0, -1).join("/")));
    const shared = parents.size === 1 ? [...parents][0]!.split("/").pop() : "";
    const computerId = cloud ? CLOUD_COMPUTER : await localComputerId();
    const { project } = (await fx.projects.create({ ...(computerId ? { computerId } : {}), ...(shared ? { name: shared } : {}), repos })) as { project: Project };
    await refresh();
    return project;
  }, [fx, refresh, localComputerId]);
  const addRepoPath = useCallback(async (projectId: string, path: string, cloud = false) => {
    const d = cloud || fx.bridged ? await fx.opOn<{ vcs: "git" | "none"; branch?: string; remotes?: string[] }>(cloud, "projects.detect", { path }).catch(() => null) : null;
    const gh = ghRepoOf(d?.remotes?.[0]?.split(/\s+/)[1] ?? null);
    const { project } = (await fx.projects.addRepo(projectId, { path, ...(d ? { vcs: d.vcs } : {}), ...(gh ? { kind: "github", remoteUrl: `https://github.com/${gh.owner}/${gh.repo}`, defaultBranch: d?.branch ?? null } : {}) })) as { project: Project };
    await refresh();
    return project;
  }, [fx, refresh]);
  const removeRepo = useCallback(async (projectId: string, repoId: string) => {
    const { project } = (await fx.projects.removeRepo(projectId, repoId)) as { project: Project };
    await refresh();
    return project;
  }, [fx, refresh]);
  const importGithub = useCallback(async (url: string) => {
    const computerId = await localComputerId();
    const { project, clone } = await fx.projects.importGithub({ url, ...(computerId ? { computerId } : {}) });
    const p = project as Project;
    await refresh(); // the project shows up now with its "Cloning" marker, not only when the clone ends
    try {
      const r = await fx.op<{ path: string; branch: string; defaultBranch: string }>("projects.clone", { url: clone.url, dest: clone.dest, branch: clone.branch, authHeader: clone.authHeader });
      await fx.projects.cloneResult(p.id, { ok: true, ...r });
    } catch (e) {
      await fx.projects.cloneResult(p.id, { ok: false, error: e instanceof Error ? e.message : "clone failed" });
      await refresh();
      throw e;
    }
    await refresh();
    return p;
  }, [fx, refresh, localComputerId]);
  const patchProject = useCallback(async (id: string, patch: Record<string, unknown>) => {
    const { project } = (await fx.projects.patch(id, patch)) as { project: Project };
    setProjects((ps) => ps?.map((p) => (p.id === id ? { ...p, ...project } : p)) ?? ps);
    return project;
  }, [fx]);

  const value = useMemo<FactoryState>(() => ({ projects, error, rows, computer, refresh, git, repoPath, addPath, addPaths, addRepoPath, removeRepo, localComputerId, importGithub, patchProject, connect, fx }),
    [projects, error, rows, computer, refresh, git, repoPath, addPath, addPaths, addRepoPath, removeRepo, localComputerId, importGithub, patchProject, connect, fx]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// ---- the chat <-> project link
const PENDING = "vixi:new-chat-project";
/** "New chat in <project>": remembered until the chat exists, then `bindPendingChat` records it with control. */
export function setPendingProject(p: { projectId: string; repoId: string | null } | null): void {
  try { if (p) sessionStorage.setItem(PENDING, JSON.stringify(p)); else sessionStorage.removeItem(PENDING); } catch { /* storage blocked */ }
  try { window.dispatchEvent(new Event(PENDING_EVENT)); } catch { /* no window */ }
}
const PENDING_EVENT = "vixi:pending-project";
export function peekPendingProject(): { projectId: string; repoId: string | null } | null {
  try { return JSON.parse(sessionStorage.getItem(PENDING) || "null"); } catch { return null; }
}
/** The project the next chat will belong to (set by "New chat in <project>"), so the empty chat can say so. */
export function usePendingProject(): { projectId: string; repoId: string | null } | null {
  const [v, setV] = useState<{ projectId: string; repoId: string | null } | null>(null);
  useEffect(() => { const f = () => setV(peekPendingProject()); f(); window.addEventListener(PENDING_EVENT, f); return () => window.removeEventListener(PENDING_EVENT, f); }, []);
  return v;
}
export function takePendingProject(): { projectId: string; repoId: string | null } | null {
  try { const v = JSON.parse(sessionStorage.getItem(PENDING) || "null"); sessionStorage.removeItem(PENDING); window.dispatchEvent(new Event(PENDING_EVENT)); return v; } catch { return null; }
}

// ---- code_delegate card  -> delegation card
export interface DelegationCardJson { card?: string; agent?: string; why?: string; model?: string | null; cost_usd?: number | null; cost_note?: string; worktree?: string | null; branch?: string | null; outcome?: string; result?: string; run_id?: string }
export function delegationOfCard(c: DelegationCardJson, task?: string): Delegation {
  const agent = (String(c.agent ?? "hermes").replace(/_/g, "-") as AgentId);
  const status: Delegation["status"] = c.outcome === "completed" ? "done" : c.outcome === "failed" || c.outcome === "blocked" || c.outcome === "limited" ? "failed" : c.outcome === "cancelled" ? "failed" : "running";
  return { id: c.run_id ?? `${agent}-${c.why ?? ""}`, agent, task: task ?? c.why ?? "", why: c.outcome === "blocked" ? (c.result ?? "") : (c.why ?? ""), worktree: c.worktree ?? null, branch: c.branch ?? null, status,
    cost: c.cost_usd != null ? `$${c.cost_usd.toFixed(2)}` : c.cost_note ?? null, result: c.result ?? null };
}

// ---- coder.event stream -> chat steps
export interface CoderView {
  runId: string | null; agent: AgentId; state: "starting" | "working" | "waiting" | "done" | "failed";
  steps: Array<{ id: string; label: string; detail?: string; status: "ok" | "failed" | "running" | "waiting"; kind: "tool" | "edit" | "message" }>;
  diffs: Array<{ id: string; path: string; unified: string; additions: number; deletions: number }>;
  approvals: Array<{ id: string; title: string; detail: string; tool: string; answered: "once" | "project" | "decline" | null }>;
  message: string; cost: number | null; outcome: string | null;
}
export const emptyCoderView = (agent: AgentId): CoderView => ({ runId: null, agent, state: "starting", steps: [], diffs: [], approvals: [], message: "", cost: null, outcome: null });
export function reduceCoder(v: CoderView, e: CoderEvent): CoderView {
  const s = (k: string) => (typeof e[k] === "string" ? (e[k] as string) : "");
  switch (e.type) {
    case "run.started": return { ...v, runId: e.run_id ?? v.runId, state: "working" };
    case "status": return { ...v, state: e.state === "waiting_approval" ? "waiting" : e.state === "idle" ? v.state : "working" };
    case "tool.started": return { ...v, steps: [...v.steps, { id: s("id"), label: s("title") || s("name"), status: "running", kind: s("kind") === "edit" ? "edit" : "tool" }] };
    case "tool.finished": return { ...v, steps: v.steps.map((x) => (x.id === s("id") ? { ...x, status: e.ok === false ? "failed" : "ok" } : x)) };
    case "diff": return { ...v, diffs: [...v.diffs.filter((d) => d.id !== s("id") + s("path")), { id: s("id") + s("path"), path: s("path"), unified: s("unified"), additions: Number(e.additions ?? 0), deletions: Number(e.deletions ?? 0) }] };
    case "approval.request": return { ...v, state: "waiting", approvals: [...v.approvals, { id: s("id"), title: s("title"), detail: s("detail"), tool: s("tool"), answered: null }] };
    case "approval.resolved": return { ...v, state: "working", approvals: v.approvals.map((a) => (a.id === s("id") ? { ...a, answered: e.decision === "decline" ? "decline" : e.decision === "allow_session" ? "project" : "once" } : a)) };
    case "message": return { ...v, message: s("text") };
    case "usage": return typeof e.cost_usd === "number" ? { ...v, cost: (v.cost ?? 0) + e.cost_usd } : v;
    case "error": return { ...v, state: "failed", message: s("message") || v.message };
    case "run.finished": return { ...v, state: e.outcome === "completed" ? "done" : "failed", outcome: s("outcome") };
    default: return v;
  }
}

/** Binds a just-created chat to the project it was started from: its own worktree when the computer is reachable and the repo is
 *  git (the worktree path is recorded with control), else the shared folder. Never throws into the chat: returns the mode used. */
export const FACTORY_REFRESH = "vixi:factory-refresh";
export async function bindChatToProject(fx: Fx, sessionId: string, pp: { projectId: string; repoId: string | null }): Promise<"worktree" | "shared"> {
  try { return await bindInner(fx, sessionId, pp); } finally { window.dispatchEvent(new Event(FACTORY_REFRESH)); }
}
async function bindInner(fx: Fx, sessionId: string, pp: { projectId: string; repoId: string | null }): Promise<"worktree" | "shared"> {
  const { project } = (await fx.projects.get(pp.projectId)) as { project: Project };
  const repo = project.repos.find((r) => r.id === pp.repoId) ?? project.repos[0];
  if (repo && repo.vcs === "git" && fx.bridged && project.computerId !== CLOUD_COMPUTER) {   // a cloud project has one shared workspace folder
    try {
      const w = await fx.op<{ path: string; branch: string; base: string }>("projects.worktree.create", { repo: repo.path, chatId: sessionId });
      await fx.projects.setSessionProject(sessionId, { projectId: project.id, repoId: repo.id, mode: "worktree" });
      await fx.projects.recordWorktree(project.id, sessionId, { repoId: repo.id, worktreePath: w.path, worktreeBranch: w.branch, baseBranch: w.base });
      return "worktree";
    } catch { /* fall through: a shared chat still works */ }
  }
  await fx.projects.setSessionProject(sessionId, { projectId: project.id, repoId: repo?.id, mode: "shared" });
  return "shared";
}
