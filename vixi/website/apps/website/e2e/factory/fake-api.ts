// In-memory fake of the Projects REST contract (qa-archive/software-factory/FACTORY-API.md v1) for page.route().
// Mocked clone provider: import-github returns a clone spec; the "computer" step is simulated by clone-result.
import type { Page, Route } from "@playwright/test";

type Json = Record<string, any>;
export function factoryApi(page: Page, opts: { latencyMs?: number; failList?: boolean; slowList?: boolean } = {}) {
  const projects: Json[] = []; const chats: Json[] = []; const memory = new Map<string, { text: string; version: number }>();
  const calls: Array<{ m: string; path: string; body: any }> = [];
  let n = 0; const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const now = () => new Date().toISOString();
  const base = (b: Json): Json => {
    const repos = (b.repos ?? []).map((r: Json, i: number) => ({ id: id(), projectId: "", path: r.path, name: r.name ?? String(r.path).split("/").pop(), kind: r.kind ?? "folder", remoteUrl: r.remoteUrl ?? null, defaultBranch: r.defaultBranch ?? "main", vcs: r.vcs ?? "git", position: i }));
    const p = { id: id(), name: b.name ?? repos[0]?.name ?? "Untitled", emoji: b.emoji ?? null, color: b.color ?? null, computerId: b.computerId ?? null, status: "ready", statusDetail: null,
      agentPolicy: { allow: null, defaultAgent: "hermes", defaultModel: null, ...(b.agentPolicy ?? {}) }, memoryVersion: 0, pinned: false, archivedAt: null, lastActiveAt: now(), createdAt: now(), updatedAt: now(), repos };
    repos.forEach((r: Json) => (r.projectId = p.id)); return p;
  };
  const out = (p: Json) => ({ ...p, chatCount: chats.filter((c) => c.projectId === p.id).length });
  const err = (route: Route, status: number, code: string, message: string) => route.fulfill({ status, json: { error: { code, message } } });
  const api = {
    projects, chats, calls, memory,
    seed(b: Json) { const p = base(b); projects.push(p); return p; },
    seedChat(projectId: string, title: string) { const c = { sessionId: id(), projectId, repoId: null, mode: "shared", worktreePath: null, worktreeBranch: null, baseBranch: null, title, lastActive: now(), addedAt: now() }; chats.push(c); return c; },
  };
  page.route(/\/v1\/(projects|sessions)/, async (route) => {
    const req = route.request(); const u = new URL(req.url()); const m = req.method(); const path = u.pathname.replace(/^.*\/v1/, "");
    let body: any = null; try { body = req.postDataJSON(); } catch { /* none */ }
    calls.push({ m, path, body });
    if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
    const seg = path.split("/").filter(Boolean);
    if (m === "GET" && path === "/projects") { if (opts.slowList) return; if (opts.failList) return err(route, 500, "internal", "boom"); return route.fulfill({ json: { projects: projects.map(out) } }); }
    if (m === "POST" && path === "/projects") { const p = base(body ?? {}); projects.push(p); return route.fulfill({ json: { project: out(p) } }); }
    if (m === "POST" && path === "/projects/import-github") {
      const name = String(body.url).replace(/\.git$/, "").split("/").pop();
      // Where the clone goes, as control decides it (services/control/src/services/projects.ts): <destDir>/<repo name>,
      // on the Vixi cloud computer under its workspace (/opt/data/workspaces), on a person's computer under their folder.
      const dest = body.target === "cloud" ? `${String(body.destDir ?? "/opt/data/workspaces").replace(/\/+$/, "")}/${name}` : `/Users/mock/dev/${name}`;
      const p = base({ name, repos: [] }); p.status = "cloning"; projects.push(p);
      // the "computer" finishes the clone shortly after (a URL containing "private" fails like a missing access right would)
      setTimeout(() => {
        if (/private/.test(body.url)) { p.status = "error"; p.statusDetail = "Vixi could not reach that repo. Check the link and that GitHub is connected."; }
        else { p.status = "ready"; p.repos = [{ id: id(), projectId: p.id, path: dest, name, kind: "github", remoteUrl: body.url, defaultBranch: "main", vcs: "git", position: 0 }]; }
      }, 800);
      return route.fulfill({ json: { project: out(p), clone: { op: "projects.clone", url: body.url, dest, branch: body.branch } } });
    }
    const p = projects.find((x) => x.id === seg[1]);
    if (seg[0] === "projects" && seg[1] && seg[1] !== "scratch" && !p) return err(route, 404, "not_found", "No such project");
    if (seg[0] === "projects" && seg.length === 2) {
      if (m === "GET") return route.fulfill({ json: { project: out(p!) } });
      if (m === "PATCH") { const { agentPolicy, ...rest } = body; Object.assign(p!, rest, { updatedAt: now() }); if (agentPolicy) p!.agentPolicy = { ...p!.agentPolicy, ...agentPolicy }; return route.fulfill({ json: { project: out(p!) } }); }
      if (m === "DELETE") { projects.splice(projects.indexOf(p!), 1); return route.fulfill({ json: { ok: true } }); }
    }
    if (seg[2] === "repos" && m === "POST") { const r = base({ repos: [body] }).repos[0]; r.projectId = p!.id; r.position = p!.repos.length; p!.repos.push(r); return route.fulfill({ json: { project: out(p!) } }); }
    if (seg[2] === "memory" && seg[3] === "detect" && m === "POST") {
      const cur = memory.get(p!.id); if (cur?.text) return err(route, 409, "memory_not_empty", "Memory already has text");
      memory.set(p!.id, { text: body.text, version: 1 }); p!.memoryVersion = 1; return route.fulfill({ json: { memory: { ...memory.get(p!.id), updatedAt: now(), updatedBy: "detect" } } });
    }
    if (seg[2] === "memory") {
      const cur = memory.get(p!.id) ?? { text: "", version: 0 };
      if (m === "GET") return route.fulfill({ json: { memory: { ...cur, updatedAt: now(), updatedBy: "user" } } });
      if (m === "PUT") {
        if (body.expectedVersion != null && body.expectedVersion !== cur.version) return err(route, 409, "version_conflict", "Memory changed elsewhere");
        const next = { text: body.text, version: cur.version + 1 }; memory.set(p!.id, next); p!.memoryVersion = next.version;
        return route.fulfill({ json: { memory: { ...next, updatedAt: now(), updatedBy: "user" } } });
      }
    }
    if (seg[2] === "chats" && m === "GET") return route.fulfill({ json: { chats: chats.filter((c) => c.projectId === p!.id) } });
    if (seg[2] === "clone-result" && m === "POST") {
      if (body.ok) { p!.status = "ready"; p!.repos = [{ id: id(), projectId: p!.id, path: body.path, name: p!.name, kind: "github", remoteUrl: null, defaultBranch: body.defaultBranch ?? "main", vcs: "git", position: 0 }]; }
      else { p!.status = "error"; p!.statusDetail = body.error ?? "Clone failed"; }
      return route.fulfill({ json: { project: out(p!) } });
    }
    if (seg[0] === "sessions" && seg[2] === "project" && m === "PUT") {
      const prj = body.projectId ? projects.find((x) => x.id === body.projectId) : null;
      let c = chats.find((x) => x.sessionId === seg[1]);
      if (!c && prj) { c = { sessionId: seg[1], projectId: prj.id, repoId: body.repoId ?? null, mode: body.mode ?? "worktree", worktreePath: null, worktreeBranch: null, baseBranch: null, title: null, lastActive: now(), addedAt: now() }; chats.push(c); }
      else if (c && !prj) chats.splice(chats.indexOf(c), 1);
      return route.fulfill({ json: { sessionId: seg[1], project: prj ? out(prj) : null, chat: prj ? c : null } });
    }
    if (seg[0] === "projects" && seg[1] === "scratch" && seg[3] === "promote" && m === "POST") {
      const p2 = base({ name: body.name ?? "scratch", repos: [{ path: body.folder ?? `/Users/mock/scratch/${seg[2]}`, vcs: "none" }] });
      projects.push(p2); const c = api.seedChat(p2.id, "Scratch"); c.sessionId = seg[2]; c.mode = "shared";
      return route.fulfill({ json: { project: out(p2), chat: c } });
    }
    return route.fulfill({ status: 404, json: { error: { code: "not_found", message: `fake: ${m} ${path}` } } });
  });
  return api;
}

/** A fake computer bridge (the sidecar on the person's Mac): /ping and /op. Only clone and detect are answered. */
export const FAKE_BRIDGE = "http://127.0.0.1:47999";
export async function factoryBridge(page: Page, opts: { cloneMs?: number } = {}) {
  await page.addInitScript((b) => { try { localStorage.setItem("vixi:factory-bridge", JSON.stringify({ url: b, token: "e2e" })); } catch { /* blocked */ } }, FAKE_BRIDGE);
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };
  await page.route(`${FAKE_BRIDGE}/**`, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (req.url().endsWith("/ping")) return route.fulfill({ headers: cors, json: { ok: true } });
    let body: any = {}; try { body = req.postDataJSON(); } catch { /* none */ }
    if (body.op === "projects.clone") {
      await new Promise((r) => setTimeout(r, opts.cloneMs ?? 1500));
      if (/private/.test(body.url)) return route.fulfill({ status: 400, headers: cors, json: { error: { code: "clone_failed", message: "That repo could not be opened. Check the link and that GitHub is connected." } } });
      return route.fulfill({ headers: cors, json: { result: { path: body.dest, branch: "main", defaultBranch: "main" } } });
    }
    if (body.op === "projects.detect") return route.fulfill({ headers: cors, json: { result: { vcs: "git", branch: "main", remotes: [], memory: "" } } });
    return route.fulfill({ status: 400, headers: cors, json: { error: { code: "unsupported", message: "That did not work." } } });
  });
}
