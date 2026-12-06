// Mock of the Code section's projects (control routes/projects.ts + services/projects.ts), per user, in memory: the list
// the app reads on every start, and create / read / edit / delete, folders, memory, the chats of a project and a chat's
// project. Same shapes as control's projectOut / repoOut / chatOut. Not served (404 like any unknown route): GitHub
// import, clone results, promote, saved approvals writes, worktrees (apps/website/e2e/factory-app.spec.ts stubs those).
import type http from "node:http";
import { randomUUID } from "node:crypto";

interface Deps {
  json: (res: http.ServerResponse, status: number, body?: unknown) => void;
  err: (res: http.ServerResponse, status: number, code: string, message: string, details?: Record<string, unknown>) => void;
  body: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  /** Title and last activity of a chat (null: no such chat). */
  session: (userId: string, sessionId: string) => { title: string | null; lastActive: string | null } | null;
}

interface Repo { id: string; projectId: string; path: string; name: string; kind: "folder" | "github"; remoteUrl: string | null; defaultBranch: string | null; vcs: "git" | "none"; position: number }
interface Policy { allow: string[] | null; defaultAgent: string; defaultModel: string | null }
interface Project {
  id: string; name: string; emoji: string | null; color: string | null; computerId: string | null; status: "ready" | "cloning" | "error"; statusDetail: string | null;
  agentPolicy: Policy; memoryVersion: number; pinned: boolean; archivedAt: string | null; lastActiveAt: string; createdAt: string; updatedAt: string; repos: Repo[];
}
interface Rec { p: Project; memory: string; memoryBy: "user" | "agent" | "detect"; memoryUpdatedAt: string }
interface Chat { sessionId: string; projectId: string; repoId: string | null; mode: "worktree" | "shared" | "scratch"; worktreePath: string | null; worktreeBranch: string | null; baseBranch: string | null; addedAt: string }
interface Store { projects: Map<string, Rec>; chats: Map<string, Chat> }

const MAX_PROJECTS = 200, MAX_REPOS = 20, MEMORY_MAX = 20_000;
const DEFAULT_POLICY: Policy = { allow: null, defaultAgent: "hermes", defaultModel: null };
const base = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : null);
const optStr = (v: unknown, max: number): string | null | undefined => (v === undefined ? undefined : v === null ? null : str(v, max));

export function createProjectsMock(d: Deps) {
  const stores = new Map<string, Store>();
  const store = (uid: string) => { let s = stores.get(uid); if (!s) stores.set(uid, (s = { projects: new Map(), chats: new Map() })); return s; };
  const now = () => new Date().toISOString();
  const out = (s: Store, r: Rec, withCount = false) => ({
    ...r.p, repos: [...r.p.repos].sort((a, b) => a.position - b.position),
    ...(withCount ? { chatCount: [...s.chats.values()].filter((c) => c.projectId === r.p.id).length } : {}),
  });
  const chatOut = (uid: string, c: Chat) => { const x = d.session(uid, c.sessionId); return { ...c, title: x?.title ?? null, lastActive: x?.lastActive ?? null }; };
  const repoOf = (projectId: string, b: Record<string, unknown>, position: number): Repo | null => {
    const path = str(b.path, 1024);
    if (!path || path.includes("\0")) return null;
    return {
      id: randomUUID(), projectId, path, name: str(b.name, 120) ?? base(path), kind: b.kind === "github" ? "github" : "folder",
      remoteUrl: optStr(b.remoteUrl, 500) ?? null, defaultBranch: optStr(b.defaultBranch, 200) ?? null, vcs: b.vcs === "none" ? "none" : "git", position,
    };
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, uid: string): Promise<boolean> {
    const p = url.pathname, m = req.method ?? "GET";
    const s = store(uid);
    let mm: RegExpMatchArray | null;

    // A chat's project (PUT /v1/sessions/<id>/project {projectId | null, repoId?, mode?}).
    if ((mm = p.match(/^\/v1\/sessions\/([^/]+)\/project$/)) && m === "PUT") {
      const sessionId = decodeURIComponent(mm[1]!);
      const b = await d.body(req);
      if (b.projectId === null) { s.chats.delete(sessionId); d.json(res, 200, { sessionId, project: null, chat: null }); return true; }
      const r = s.projects.get(String(b.projectId ?? ""));
      if (!r) { d.err(res, 404, "not_found", "Project not found"); return true; }
      let repoId = typeof b.repoId === "string" ? b.repoId : null;
      if (repoId && !r.p.repos.some((x) => x.id === repoId)) { d.err(res, 404, "not_found", "Folder not found"); return true; }
      if (!repoId && r.p.repos.length === 1) repoId = r.p.repos[0]!.id;
      const mode = b.mode === "worktree" || b.mode === "shared" || b.mode === "scratch" ? b.mode : r.p.repos.length ? "shared" : "scratch";
      const chat: Chat = { sessionId, projectId: r.p.id, repoId, mode, worktreePath: null, worktreeBranch: null, baseBranch: null, addedAt: s.chats.get(sessionId)?.addedAt ?? now() };
      s.chats.set(sessionId, chat);
      r.p.lastActiveAt = now();
      d.json(res, 200, { sessionId, project: out(s, r), chat: chatOut(uid, chat) });
      return true;
    }
    if (!p.startsWith("/v1/projects")) return false;

    if (p === "/v1/projects" && m === "GET") {
      const archived = ["1", "true"].includes(url.searchParams.get("archived") ?? "");
      // Like control: pinned first, then the most recently active.
      const rows = [...s.projects.values()].filter((r) => archived || !r.p.archivedAt)
        .sort((a, b) => Number(b.p.pinned) - Number(a.p.pinned) || b.p.lastActiveAt.localeCompare(a.p.lastActiveAt));
      res.setHeader("cache-control", "no-store");
      d.json(res, 200, { projects: rows.map((r) => out(s, r, true)) });
      return true;
    }
    if (p === "/v1/projects" && m === "POST") {
      const b = await d.body(req);
      if (s.projects.size >= MAX_PROJECTS) { d.err(res, 409, "limit", `You can have up to ${MAX_PROJECTS} projects.`); return true; }
      const raw = Array.isArray(b.repos) ? (b.repos as Record<string, unknown>[]) : [];
      const id = randomUUID();
      const repos = raw.map((x, i) => repoOf(id, x ?? {}, i));
      if (raw.length > MAX_REPOS || repos.some((x) => !x) || (b.name !== undefined && !str(b.name, 120))) { d.err(res, 400, "invalid", "Invalid project."); return true; }
      if (new Set(repos.map((x) => x!.path)).size !== repos.length) { d.err(res, 400, "invalid", "The same folder is listed twice"); return true; }
      const t = now();
      const r: Rec = {
        p: {
          id, name: str(b.name, 120) ?? repos[0]?.name ?? "New project", emoji: optStr(b.emoji, 16) ?? null, color: optStr(b.color, 24) ?? null,
          computerId: optStr(b.computerId, 200) ?? null, status: "ready", statusDetail: null, agentPolicy: { ...DEFAULT_POLICY }, memoryVersion: 1, pinned: false,
          archivedAt: null, lastActiveAt: t, createdAt: t, updatedAt: t, repos: repos as Repo[],
        },
        memory: "", memoryBy: "user", memoryUpdatedAt: t,
      };
      s.projects.set(id, r);
      d.json(res, 200, { project: out(s, r) });
      return true;
    }

    if (!(mm = p.match(/^\/v1\/projects\/([^/]+)(?:\/(repos|memory|approvals|chats)(?:\/([^/]+))?)?$/))) return false;
    const sub = mm[2], subId = mm[3] ? decodeURIComponent(mm[3]) : null;
    // Routes this mock does not serve (import-github, scratch/…/promote, clone-result, memory/detect, worktrees) fall through.
    if (["import-github", "scratch"].includes(mm[1]!) || (sub === "memory" && subId) || (sub === "chats" && subId) || (sub === "approvals" && (subId || m !== "GET"))) return false;
    const r = s.projects.get(decodeURIComponent(mm[1]!));
    if (!r) { d.err(res, 404, "not_found", "Project not found"); return true; }

    if (!sub && m === "GET") { res.setHeader("cache-control", "no-store"); d.json(res, 200, { project: out(s, r) }); return true; }
    if (!sub && m === "PATCH") {
      const b = await d.body(req);
      if (b.name !== undefined) { const n = str(b.name, 120); if (!n) { d.err(res, 400, "invalid", "Invalid project."); return true; } r.p.name = n; }
      if (b.emoji !== undefined) r.p.emoji = optStr(b.emoji, 16) ?? null;
      if (b.color !== undefined) r.p.color = optStr(b.color, 24) ?? null;
      if (typeof b.pinned === "boolean") r.p.pinned = b.pinned;
      if (b.computerId !== undefined) r.p.computerId = optStr(b.computerId, 200) ?? null;
      if (typeof b.archived === "boolean") r.p.archivedAt = b.archived ? (r.p.archivedAt ?? now()) : null;
      r.p.updatedAt = now();
      d.json(res, 200, { project: out(s, r) });
      return true;
    }
    if (!sub && m === "DELETE") {
      // Like control: the chats stay, only their link to the project goes.
      s.projects.delete(r.p.id);
      for (const [sid, c] of s.chats) if (c.projectId === r.p.id) s.chats.delete(sid);
      d.json(res, 200, { ok: true });
      return true;
    }
    if (sub === "repos" && !subId && m === "POST") {
      const repo = repoOf(r.p.id, await d.body(req), r.p.repos.length);
      if (!repo || r.p.repos.length >= MAX_REPOS) { d.err(res, 400, "invalid", "Invalid folder."); return true; }
      if (r.p.repos.some((x) => x.path === repo.path)) { d.err(res, 409, "conflict", "That folder is already in this project"); return true; }
      r.p.repos.push(repo); r.p.updatedAt = now();
      d.json(res, 200, { project: out(s, r) });
      return true;
    }
    if (sub === "repos" && subId && m === "DELETE") {
      if (!r.p.repos.some((x) => x.id === subId)) { d.err(res, 404, "not_found", "Folder not found"); return true; }
      r.p.repos = r.p.repos.filter((x) => x.id !== subId); r.p.updatedAt = now();
      for (const c of s.chats.values()) if (c.repoId === subId) c.repoId = null;
      d.json(res, 200, { project: out(s, r) });
      return true;
    }
    if (sub === "memory" && m === "GET") {
      res.setHeader("cache-control", "no-store");
      d.json(res, 200, { memory: { text: r.memory, version: r.p.memoryVersion, updatedAt: r.memoryUpdatedAt, updatedBy: r.memoryBy } });
      return true;
    }
    if (sub === "memory" && m === "PUT") {
      const b = await d.body(req);
      if (typeof b.text !== "string" || b.text.length > MEMORY_MAX) { d.err(res, 400, "invalid", "Invalid memory."); return true; }
      if (b.expectedVersion !== undefined && b.expectedVersion !== r.p.memoryVersion) {
        d.err(res, 409, "version_conflict", "The memory changed since you opened it", { current: { text: r.memory, version: r.p.memoryVersion } });
        return true;
      }
      r.memory = b.text; r.p.memoryVersion += 1; r.memoryBy = "user"; r.memoryUpdatedAt = r.p.updatedAt = now();
      d.json(res, 200, { memory: { text: r.memory, version: r.p.memoryVersion } });
      return true;
    }
    if (sub === "approvals" && m === "GET") { res.setHeader("cache-control", "no-store"); d.json(res, 200, { approvals: [] }); return true; }
    if (sub === "chats" && m === "GET") {
      const chats = [...s.chats.values()].filter((c) => c.projectId === r.p.id).map((c) => chatOut(uid, c))
        .sort((a, b) => (b.lastActive ?? b.addedAt).localeCompare(a.lastActive ?? a.addedAt));
      res.setHeader("cache-control", "no-store");
      d.json(res, 200, { chats });
      return true;
    }
    return false;
  }

  return {
    handle,
    /** sessionId -> projectId for the chats of these projects (GET /v1/settings/notify `projectChats`). */
    chatsOf: (uid: string, projectIds: string[]) =>
      Object.fromEntries([...store(uid).chats.values()].filter((c) => projectIds.includes(c.projectId)).map((c) => [c.sessionId, c.projectId])),
    reset: () => stores.clear(),
  };
}
