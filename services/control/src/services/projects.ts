// Software-factory projects (docs/proposals/FACTORY-API.md): repo folders on a computer, per-project chat list, versioned memory,
// per-chat worktree record, agent policy (data model only: Lanes B/C enforce, D/E show it). Folder/git work happens in the sidecar
// (python/hermes_node/projects.py); control stores what it reports.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../context";
import { AGENT_IDS, type AgentPolicy, chatSessions, DEFAULT_POLICY, projectApprovals, projectChats, projectMemoryVersions, projectRepos, projects } from "../db/schema";
import { createHmac } from "node:crypto";
import { HttpError, forbidden, invalid, notFound } from "../lib/errors";
import { safeEqual } from "../lib/crypto";
import { CHANNEL_PREFIX } from "../lib/events";
import { APPROVAL_KINDS } from "../db/project-schema";

export const MAX_PROJECTS = 200;
export const MAX_REPOS = 20;
export const MEMORY_MAX = 20000;
export const MEMORY_VERSIONS_KEPT = 30;

const Agent = z.enum(AGENT_IDS);
export const PolicyPatch = z.object({
  allow: z.array(Agent).max(AGENT_IDS.length).nullable().optional(),
  defaultAgent: Agent.optional(),
  defaultModel: z.string().trim().min(1).max(120).nullable().optional(),
});
const Path = z.string().trim().min(1).max(1024).refine((s) => !s.includes("\0"), "bad path");
export const RepoBody = z.object({
  path: Path, name: z.string().trim().min(1).max(120).optional(), kind: z.enum(["folder", "github"]).optional(),
  remoteUrl: z.string().trim().max(500).nullable().optional(), defaultBranch: z.string().trim().max(200).nullable().optional(),
  vcs: z.enum(["git", "none"]).optional(),
});
export const CreateBody = z.object({
  name: z.string().trim().min(1).max(120).optional(), emoji: z.string().trim().max(16).nullable().optional(),
  color: z.string().trim().max(24).nullable().optional(), computerId: z.string().trim().max(200).nullable().optional(),
  repos: z.array(RepoBody).max(MAX_REPOS).default([]), agentPolicy: PolicyPatch.optional(),
});
export const PatchBody = z.object({
  name: z.string().trim().min(1).max(120).optional(), emoji: z.string().trim().max(16).nullable().optional(),
  color: z.string().trim().max(24).nullable().optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(),
  computerId: z.string().trim().max(200).nullable().optional(), agentPolicy: PolicyPatch.optional(),
});
export const RepoPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(), defaultBranch: z.string().trim().max(200).nullable().optional(),
  vcs: z.enum(["git", "none"]).optional(), position: z.number().int().min(0).max(1000).optional(),
});
export const MemoryBody = z.object({ text: z.string().max(MEMORY_MAX), expectedVersion: z.number().int().min(1).optional() });
export const AssignBody = z.object({ projectId: z.string().uuid().nullable(), repoId: z.string().uuid().nullable().optional(), mode: z.enum(["worktree", "shared", "scratch"]).optional() });
export const WorktreeBody = z.union([
  z.object({ clear: z.literal(true) }),
  z.object({ repoId: z.string().uuid(), worktreePath: Path, worktreeBranch: z.string().trim().min(1).max(200), baseBranch: z.string().trim().max(200).nullable().optional() }),
]);
export const ImportBody = z.object({
  url: z.string().trim().max(500).regex(/^https:\/\/[^\s]+$/, "needs an https clone url"), computerId: z.string().trim().max(200).nullable().optional(),
  destDir: Path.optional(), branch: z.string().trim().max(200).optional(), name: z.string().trim().min(1).max(120).optional(),
  target: z.enum(["cloud", "computer"]).optional(),   // "cloud": the clone runs on the person's Vixi cloud computer (its workspace), no paired computer needed
});
/** `projects.computer_id` of a project that lives on the Vixi cloud computer (the per-user instance's workspace volume). */
export const CLOUD_COMPUTER = "cloud";
export const CLOUD_ROOT = "/opt/data/workspaces";
export const CloneResult = z.object({ ok: z.boolean(), path: Path.optional(), branch: z.string().max(200).nullable().optional(), defaultBranch: z.string().max(200).nullable().optional(), error: z.string().max(500).optional() });
export const PromoteBody = z.object({ name: z.string().trim().min(1).max(120).optional(), folder: Path.optional(), computerId: z.string().trim().max(200).nullable().optional() });

// ───────────── How a GitHub https url becomes credentials for `projects.clone` ─────────────
export type CloneProvider = (ctx: Ctx, userId: string, req: { url: string; branch?: string }) => Promise<{ cloneUrl: string; authHeader?: string }>;
let cloneProvider: CloneProvider = async (_c, _u, r) => ({ cloneUrl: r.url });
export function setCloneProvider(fn: CloneProvider): void { cloneProvider = fn; }

// ───────────── shapes ─────────────
type ProjectRow = typeof projects.$inferSelect;
type RepoRow = typeof projectRepos.$inferSelect;
type ChatRow = typeof projectChats.$inferSelect;
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const base = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

const repoOut = (r: RepoRow) => ({ id: r.id, projectId: r.projectId, path: r.path, name: r.name, kind: r.kind, remoteUrl: r.remoteUrl, defaultBranch: r.defaultBranch, vcs: r.vcs, position: r.position });
const projectOut = (p: ProjectRow, repos: RepoRow[], chatCount?: number) => ({
  id: p.id, name: p.name, emoji: p.emoji, color: p.color, computerId: p.computerId, status: p.status, statusDetail: p.statusDetail,
  agentPolicy: p.agentPolicy, memoryVersion: p.memoryVersion, pinned: p.pinned, archivedAt: iso(p.archivedAt),
  lastActiveAt: p.lastActiveAt.toISOString(), createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(),
  repos: repos.sort((a, b) => a.position - b.position).map(repoOut), ...(chatCount !== undefined ? { chatCount } : {}),
});
export type ProjectOut = ReturnType<typeof projectOut>;

const chatOut = (c: ChatRow, title: string | null, lastActive: Date | null) => ({
  sessionId: c.sessionId, projectId: c.projectId, repoId: c.repoId, mode: c.mode, worktreePath: c.worktreePath, worktreeBranch: c.worktreeBranch,
  baseBranch: c.baseBranch, title, lastActive: iso(lastActive), addedAt: c.addedAt.toISOString(),
});

export function mergePolicy(cur: AgentPolicy, p?: z.infer<typeof PolicyPatch>): AgentPolicy {
  const next: AgentPolicy = {
    allow: p && p.allow !== undefined ? (p.allow === null ? null : [...new Set(p.allow)]) : cur.allow,
    defaultAgent: p?.defaultAgent ?? cur.defaultAgent,
    defaultModel: p && p.defaultModel !== undefined ? p.defaultModel : cur.defaultModel,
  };
  if (next.allow && !next.allow.includes(next.defaultAgent)) {
    if (p?.defaultAgent && p.allow === undefined) throw invalid("The default agent is switched off for this project. Turn it on first.");
    next.defaultAgent = next.allow[0] ?? "hermes";   // the default must be one the project may use; an empty allow-list means none at all
    if (!next.allow.length) next.defaultAgent = cur.defaultAgent;
  }
  return next;
}

async function getRow(ctx: Ctx, userId: string, id: string): Promise<ProjectRow> {
  const [r] = await ctx.db.select().from(projects).where(and(eq(projects.id, id), eq(projects.userId, userId)));
  if (!r) throw notFound("Project not found");
  return r;
}
async function reposOf(ctx: Ctx, ids: string[]): Promise<Map<string, RepoRow[]>> {
  const m = new Map<string, RepoRow[]>();
  if (!ids.length) return m;
  for (const r of await ctx.db.select().from(projectRepos).where(inArray(projectRepos.projectId, ids))) m.set(r.projectId, [...(m.get(r.projectId) ?? []), r]);
  return m;
}
export async function getProject(ctx: Ctx, userId: string, id: string): Promise<ProjectOut> {
  const p = await getRow(ctx, userId, id);
  return projectOut(p, (await reposOf(ctx, [id])).get(id) ?? []);
}
const touch = (ctx: Ctx, id: string) => ctx.db.update(projects).set({ updatedAt: new Date(ctx.clock.now()) }).where(eq(projects.id, id));

export async function listProjects(ctx: Ctx, userId: string, o: { archived?: boolean } = {}): Promise<ProjectOut[]> {
  const rows = await ctx.db.select().from(projects).where(and(eq(projects.userId, userId), o.archived ? sql`true` : sql`${projects.archivedAt} is null`))
    .orderBy(desc(projects.pinned), desc(projects.lastActiveAt));
  const repos = await reposOf(ctx, rows.map((r) => r.id));
  const counts = new Map<string, number>();
  if (rows.length) for (const c of await ctx.db.select({ id: projectChats.projectId, n: sql<number>`count(*)::int` }).from(projectChats)
    .where(inArray(projectChats.projectId, rows.map((r) => r.id))).groupBy(projectChats.projectId)) counts.set(c.id, Number(c.n));
  return rows.map((r) => projectOut(r, repos.get(r.id) ?? [], counts.get(r.id) ?? 0));
}

async function insertRepos(ctx: Ctx, projectId: string, repos: z.infer<typeof RepoBody>[], from = 0) {
  if (!repos.length) return;
  await ctx.db.insert(projectRepos).values(repos.map((r, i) => ({
    projectId, path: r.path, name: r.name ?? base(r.path), kind: r.kind ?? "folder", remoteUrl: r.remoteUrl ?? null,
    defaultBranch: r.defaultBranch ?? null, vcs: r.vcs ?? "git", position: from + i,
  })));
}

export async function createProject(ctx: Ctx, userId: string, b: z.infer<typeof CreateBody>, extra: Partial<typeof projects.$inferInsert> = {}): Promise<ProjectOut> {
  const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(projects).where(eq(projects.userId, userId)) as [{ n: number }];
  if (Number(n) >= MAX_PROJECTS) throw new HttpError(409, "limit", `You can have up to ${MAX_PROJECTS} projects.`);
  const paths = b.repos.map((r) => r.path);
  if (new Set(paths).size !== paths.length) throw invalid("The same folder is listed twice");
  const name = b.name ?? (b.repos[0] ? (b.repos[0].name ?? base(b.repos[0].path)) : "New project");
  const now = new Date(ctx.clock.now());
  const [row] = await ctx.db.insert(projects).values({
    userId, name, emoji: b.emoji ?? null, color: b.color ?? null, computerId: b.computerId ?? null,
    agentPolicy: mergePolicy(DEFAULT_POLICY, b.agentPolicy), lastActiveAt: now, createdAt: now, updatedAt: now, memoryUpdatedAt: now, ...extra,
  }).returning();
  await insertRepos(ctx, row!.id, b.repos);
  return getProject(ctx, userId, row!.id);
}

export async function patchProject(ctx: Ctx, userId: string, id: string, p: z.infer<typeof PatchBody>): Promise<ProjectOut> {
  const r = await getRow(ctx, userId, id);
  const now = new Date(ctx.clock.now());
  await ctx.db.update(projects).set({
    ...(p.name !== undefined ? { name: p.name } : {}), ...(p.emoji !== undefined ? { emoji: p.emoji } : {}), ...(p.color !== undefined ? { color: p.color } : {}),
    ...(p.pinned !== undefined ? { pinned: p.pinned } : {}), ...(p.computerId !== undefined ? { computerId: p.computerId } : {}),
    ...(p.archived !== undefined ? { archivedAt: p.archived ? (r.archivedAt ?? now) : null } : {}),
    ...(p.agentPolicy ? { agentPolicy: mergePolicy(r.agentPolicy, p.agentPolicy) } : {}), updatedAt: now,
  }).where(eq(projects.id, id));
  return getProject(ctx, userId, id);
}

export async function deleteProject(ctx: Ctx, userId: string, id: string): Promise<{ ok: true }> {
  await getRow(ctx, userId, id);
  await ctx.db.delete(projects).where(eq(projects.id, id));   // chats stay (only the link goes); folders on disk are never touched
  return { ok: true };
}

export async function addRepo(ctx: Ctx, userId: string, id: string, b: z.infer<typeof RepoBody>): Promise<ProjectOut> {
  await getRow(ctx, userId, id);
  const cur = (await reposOf(ctx, [id])).get(id) ?? [];
  if (cur.length >= MAX_REPOS) throw new HttpError(409, "limit", `A project can have up to ${MAX_REPOS} folders.`);
  if (cur.some((r) => r.path === b.path)) throw new HttpError(409, "conflict", "That folder is already in this project");
  await insertRepos(ctx, id, [b], Math.max(-1, ...cur.map((r) => r.position)) + 1);
  await touch(ctx, id);
  return getProject(ctx, userId, id);
}
export async function patchRepo(ctx: Ctx, userId: string, id: string, repoId: string, p: z.infer<typeof RepoPatch>): Promise<ProjectOut> {
  await getRow(ctx, userId, id);
  const [r] = await ctx.db.update(projectRepos).set({
    ...(p.name !== undefined ? { name: p.name } : {}), ...(p.defaultBranch !== undefined ? { defaultBranch: p.defaultBranch } : {}),
    ...(p.vcs !== undefined ? { vcs: p.vcs } : {}), ...(p.position !== undefined ? { position: p.position } : {}),
  }).where(and(eq(projectRepos.id, repoId), eq(projectRepos.projectId, id))).returning();
  if (!r) throw notFound("Folder not found");
  await touch(ctx, id);
  return getProject(ctx, userId, id);
}
export async function removeRepo(ctx: Ctx, userId: string, id: string, repoId: string): Promise<ProjectOut> {
  await getRow(ctx, userId, id);
  const del = await ctx.db.delete(projectRepos).where(and(eq(projectRepos.id, repoId), eq(projectRepos.projectId, id))).returning({ id: projectRepos.id });
  if (!del.length) throw notFound("Folder not found");
  await touch(ctx, id);
  return getProject(ctx, userId, id);
}

// ───────────── memory ─────────────
export async function getMemory(ctx: Ctx, userId: string, id: string) {
  const p = await getRow(ctx, userId, id);
  return { text: p.memory, version: p.memoryVersion, updatedAt: p.memoryUpdatedAt.toISOString(), updatedBy: p.memoryBy };
}
/** `detect` never overwrites text: it only fills an empty memory (first open). */
export async function setMemory(ctx: Ctx, userId: string, id: string, text: string, expected: number | undefined, actor: "user" | "agent" | "detect") {
  const p = await getRow(ctx, userId, id);
  if (actor === "detect" && p.memory.trim()) throw new HttpError(409, "conflict", "This project already has memory");
  if (expected !== undefined && expected !== p.memoryVersion) throw new HttpError(409, "version_conflict", "The memory changed since you opened it", { current: { text: p.memory, version: p.memoryVersion } });
  const version = p.memoryVersion + 1, now = new Date(ctx.clock.now());
  // Compare-and-set on the version so two writers cannot both win.
  const upd = await ctx.db.update(projects).set({ memory: text, memoryVersion: version, memoryBy: actor, memoryUpdatedAt: now, updatedAt: now })
    .where(and(eq(projects.id, id), eq(projects.memoryVersion, p.memoryVersion))).returning({ id: projects.id });
  if (!upd.length) throw new HttpError(409, "version_conflict", "The memory changed since you opened it");
  await ctx.db.insert(projectMemoryVersions).values({ projectId: id, version, text, actor, createdAt: now });
  await ctx.db.execute(sql`delete from project_memory_versions where project_id = ${id} and version <= ${version - MEMORY_VERSIONS_KEPT}`);
  return getMemory(ctx, userId, id);
}

// ───────────── chats ─────────────
export async function listChats(ctx: Ctx, userId: string, id: string) {
  await getRow(ctx, userId, id);
  const rows = await ctx.db.select({ c: projectChats, title: chatSessions.title, last: chatSessions.lastActive }).from(projectChats)
    .leftJoin(chatSessions, and(eq(chatSessions.userId, projectChats.userId), eq(chatSessions.id, projectChats.sessionId)))
    .where(and(eq(projectChats.projectId, id), eq(projectChats.userId, userId)));
  return rows.map((r) => chatOut(r.c, r.title, r.last)).sort((a, b) => (b.lastActive ?? b.addedAt).localeCompare(a.lastActive ?? a.addedAt));
}
async function chatOf(ctx: Ctx, userId: string, sessionId: string) {
  const [r] = await ctx.db.select({ c: projectChats, title: chatSessions.title, last: chatSessions.lastActive }).from(projectChats)
    .leftJoin(chatSessions, and(eq(chatSessions.userId, projectChats.userId), eq(chatSessions.id, projectChats.sessionId)))
    .where(and(eq(projectChats.userId, userId), eq(projectChats.sessionId, sessionId)));
  return r ? chatOut(r.c, r.title, r.last) : null;
}
export async function setSessionProject(ctx: Ctx, userId: string, sessionId: string, b: z.infer<typeof AssignBody>) {
  if (b.projectId === null) {
    await ctx.db.delete(projectChats).where(and(eq(projectChats.userId, userId), eq(projectChats.sessionId, sessionId)));
    return { sessionId, project: null, chat: null };
  }
  const p = await getRow(ctx, userId, b.projectId);
  const repos = (await reposOf(ctx, [p.id])).get(p.id) ?? [];
  let repoId = b.repoId ?? null;
  if (repoId && !repos.some((r) => r.id === repoId)) throw notFound("Folder not found");
  if (!repoId && repos.length === 1) repoId = repos[0]!.id;
  const mode = b.mode ?? (repos.length ? "shared" : "scratch");
  const now = new Date(ctx.clock.now());
  await ctx.db.insert(projectChats).values({ userId, sessionId, projectId: p.id, repoId, mode, addedAt: now })
    .onConflictDoUpdate({ target: [projectChats.userId, projectChats.sessionId], set: { projectId: p.id, repoId, mode, worktreePath: null, worktreeBranch: null, baseBranch: null } });
  await ctx.db.update(projects).set({ lastActiveAt: now }).where(eq(projects.id, p.id));
  return { sessionId, project: projectOut(p, repos), chat: await chatOf(ctx, userId, sessionId) };
}
export async function recordWorktree(ctx: Ctx, userId: string, id: string, sessionId: string, b: z.infer<typeof WorktreeBody>) {
  await getRow(ctx, userId, id);
  if ("clear" in b) {
    await ctx.db.update(projectChats).set({ worktreePath: null, worktreeBranch: null, baseBranch: null, mode: "shared" }).where(and(eq(projectChats.userId, userId), eq(projectChats.sessionId, sessionId), eq(projectChats.projectId, id)));
  } else {
    const [r] = await ctx.db.select({ id: projectRepos.id }).from(projectRepos).where(and(eq(projectRepos.id, b.repoId), eq(projectRepos.projectId, id)));
    if (!r) throw notFound("Folder not found");
    const upd = await ctx.db.update(projectChats).set({ repoId: b.repoId, mode: "worktree", worktreePath: b.worktreePath, worktreeBranch: b.worktreeBranch, baseBranch: b.baseBranch ?? null })
      .where(and(eq(projectChats.userId, userId), eq(projectChats.sessionId, sessionId), eq(projectChats.projectId, id))).returning({ s: projectChats.sessionId });
    if (!upd.length) throw notFound("That chat is not in this project");
  }
  const chat = await chatOf(ctx, userId, sessionId);
  if (!chat) throw notFound("That chat is not in this project");
  return { chat };
}

// ───────────── GitHub import and scratch promote ─────────────
export async function importGithub(ctx: Ctx, userId: string, b: z.infer<typeof ImportBody>) {
  const u = new URL(b.url);
  if (u.hostname !== "github.com" && u.hostname !== "www.github.com") throw invalid("Only github.com urls can be imported here");
  const parts = u.pathname.replace(/\.git$/, "").split("/").filter(Boolean);
  if (parts.length < 2) throw invalid("Use a repository url like https://github.com/owner/name");
  const repoName = parts[1]!;
  const url = `https://github.com/${parts[0]}/${repoName}.git`;
  const cloud = b.target === "cloud";
  if (cloud && b.destDir && b.destDir !== CLOUD_ROOT && !b.destDir.startsWith(`${CLOUD_ROOT}/`)) throw invalid("The cloud computer keeps projects in its workspace folder");
  const dest = `${(b.destDir ?? (cloud ? CLOUD_ROOT : "~/Vixi/projects")).replace(/[\\/]+$/, "")}/${repoName}`;
  const { cloneUrl, authHeader } = await cloneProvider(ctx, userId, { url, branch: b.branch });
  const project = await createProject(ctx, userId, { name: b.name ?? repoName, computerId: cloud ? CLOUD_COMPUTER : (b.computerId ?? null), repos: [{ path: dest, name: repoName, kind: "github", remoteUrl: url, defaultBranch: b.branch ?? null }] },
    { status: "cloning" });
  // The client runs the sidecar op with this spec, then reports back with POST /v1/projects/:id/clone-result.
  return { project, clone: { op: "projects.clone", url: cloneUrl, dest, ...(b.branch ? { branch: b.branch } : {}), ...(authHeader ? { authHeader } : {}) } };
}
export async function cloneResult(ctx: Ctx, userId: string, id: string, r: z.infer<typeof CloneResult>) {
  const p = await getRow(ctx, userId, id);
  if (p.status !== "cloning") throw new HttpError(409, "conflict", "This project is not cloning");
  if (!r.ok) {
    await ctx.db.update(projects).set({ status: "error", statusDetail: (r.error ?? "The clone failed").slice(0, 300), updatedAt: new Date(ctx.clock.now()) }).where(eq(projects.id, id));
  } else {
    const [repo] = await ctx.db.select().from(projectRepos).where(eq(projectRepos.projectId, id)).orderBy(projectRepos.position);
    if (repo) await ctx.db.update(projectRepos).set({ vcs: "git", ...(r.path ? { path: r.path } : {}), defaultBranch: r.defaultBranch ?? r.branch ?? repo.defaultBranch }).where(eq(projectRepos.id, repo.id));
    await ctx.db.update(projects).set({ status: "ready", statusDetail: null, updatedAt: new Date(ctx.clock.now()) }).where(eq(projects.id, id));
  }
  return { project: await getProject(ctx, userId, id) };
}
export async function promoteScratch(ctx: Ctx, userId: string, sessionId: string, b: z.infer<typeof PromoteBody>) {
  const existing = await chatOf(ctx, userId, sessionId);
  if (existing && existing.mode !== "scratch") throw new HttpError(409, "conflict", "This chat already belongs to a project");
  const [t] = await ctx.db.select({ title: chatSessions.title }).from(chatSessions).where(and(eq(chatSessions.userId, userId), eq(chatSessions.id, sessionId)));
  const project = await createProject(ctx, userId, { name: b.name ?? (t?.title?.slice(0, 80) || (b.folder ? base(b.folder) : "New project")), computerId: b.computerId ?? null, repos: b.folder ? [{ path: b.folder, vcs: "none" }] : [] });
  const r = await setSessionProject(ctx, userId, sessionId, { projectId: project.id, mode: b.folder ? "shared" : "scratch" });
  return { project: r.project, chat: r.chat };
}

// ───────────── agent (instance) ─────────────
export async function contextForSession(ctx: Ctx, userId: string, sessionId: string) {
  const chat = await chatOf(ctx, userId, sessionId);
  if (!chat) return { project: null, chat: null, memory: null };
  const p = await getProject(ctx, userId, chat.projectId);
  const m = await getMemory(ctx, userId, chat.projectId);
  return { project: p, chat, memory: { text: m.text, version: m.version }, approvals: await listApprovals(ctx, userId, chat.projectId) };
}

// ───────────── "Allow for project" approvals ─────────────
export const MAX_APPROVALS = 200;
// Never storable, whatever the caller says: delete / force-push / money / network-exfil / privilege classes (the plugin checks the same
// classes again and the purchase guard stays authoritative; packages/protocol/risk.json scores the gateway's own tools).
const NEVER = /\brm\b|\brmdir\b|\bunlink\b|\bshred\b|\bdd\b|\bmkfs|\btruncate\b|\bdelete\b|\bdrop\b|--force|\s-f\b|\+refs|\bpush\b|\breset\s+--hard|\bclean\s+-[a-z]*f|\bcurl\b|\bwget\b|\bscp\b|\brsync\b|\bnc\b|\bncat\b|\bssh\b|\bsftp\b|\bftp\b|\bsudo\b|\bchmod\b|\bchown\b|\bpay|\bpurchase|\bcheckout\b|\bstripe\b|\bcharge\b|\border\b|\bbuy\b|\btransfer\b|\bwire\b|\bpublish\b|\bdeploy\b/i;
const SHELL_META = /[;&|`$<>\n\r(){}]/;
export const ApprovalBody = z.object({
  agent: Agent, kind: z.enum(APPROVAL_KINDS), pattern: z.string().trim().min(1).max(300),
  pathScope: z.string().trim().min(1).max(500).nullable().optional(), createdBy: z.enum(["user", "agent"]).optional(),
  /** The instance's route only: the person's card answer as the edge signed it (x-hermes-approval-proof). */
  answer: z.object({ requestId: z.string().min(1).max(200), choice: z.string().min(1).max(20), proof: z.string().max(200) }).optional(),
});
const PROOF_TTL_MS = 15 * 60_000;

/**
 * An instance stores a standing rule only on a fresh, unused `session` answer the person gave on a card through the edge
 * (services/edge/src/approval-proof.ts signs it with a key derived from EDGE_SHARED_SECRET, which the instance never has).
 */
async function verifyAnswer(ctx: Ctx, userId: string, a: z.infer<typeof ApprovalBody>["answer"]) {
  const no = (why: string) => forbidden(`Allow for project needs your own answer on the card (${why})`);
  if (!a) throw no("missing");
  const m = /^v1\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(a.proof);
  if (!m) throw no("malformed");
  if (a.choice !== "session" && a.choice !== "always") throw no("not an allow-for-project answer");
  const ts = Number(m[1]);
  const now = ctx.clock.now();
  if (ts > now + 60_000 || now - ts > PROOF_TTL_MS) throw no("expired");
  const key = createHmac("sha256", ctx.env.EDGE_SHARED_SECRET).update("vixi-approval-proof-v1").digest();
  const want = createHmac("sha256", key).update(`${userId}\n${ts}\n${a.requestId}\n${a.choice}`).digest("base64url");
  if (!safeEqual(want, m[2]!)) throw no("invalid");
  const fresh = await ctx.redis.set(`${CHANNEL_PREFIX}:approval-proof:${m[2]}`, "1", "PX", PROOF_TTL_MS, "NX");
  if (fresh !== "OK") throw no("already used");
}
const approvalOut = (a: typeof projectApprovals.$inferSelect) => ({ id: a.id, projectId: a.projectId, agent: a.agent, kind: a.kind, pattern: a.pattern, pathScope: a.pathScope, createdBy: a.createdBy, createdAt: a.createdAt.toISOString() });
export type ApprovalOut = ReturnType<typeof approvalOut>;
export async function listApprovals(ctx: Ctx, userId: string, projectId: string): Promise<ApprovalOut[]> {
  await getRow(ctx, userId, projectId);
  return (await ctx.db.select().from(projectApprovals).where(eq(projectApprovals.projectId, projectId)).orderBy(projectApprovals.createdAt)).map(approvalOut);
}
export async function addApproval(ctx: Ctx, userId: string, projectId: string, b: z.infer<typeof ApprovalBody>, by: "user" | "agent"): Promise<ApprovalOut> {
  await getRow(ctx, userId, projectId);
  if (by === "agent") await verifyAnswer(ctx, userId, b.answer);
  if (NEVER.test(b.pattern) || (b.kind === "command" && SHELL_META.test(b.pattern))) throw invalid("this kind of action always asks: it can delete, send data out, push or spend money");
  const cur = await ctx.db.select().from(projectApprovals).where(eq(projectApprovals.projectId, projectId));
  const dup = cur.find((a) => a.agent === b.agent && a.kind === b.kind && a.pattern === b.pattern && (a.pathScope ?? null) === (b.pathScope ?? null));
  if (dup) return approvalOut(dup);
  if (cur.length >= MAX_APPROVALS) throw new HttpError(409, "limit", "too many project approvals; remove some first");
  const [row] = await ctx.db.insert(projectApprovals).values({ projectId, agent: b.agent, kind: b.kind, pattern: b.pattern, pathScope: b.pathScope ?? null, createdBy: by, createdAt: new Date(ctx.clock.now()) }).returning();
  return approvalOut(row!);
}
export async function deleteApproval(ctx: Ctx, userId: string, projectId: string, id: string): Promise<{ ok: true }> {
  await getRow(ctx, userId, projectId);
  const r = await ctx.db.delete(projectApprovals).where(and(eq(projectApprovals.id, id), eq(projectApprovals.projectId, projectId))).returning({ id: projectApprovals.id });
  if (!r.length) throw notFound("approval not found");
  return { ok: true };
}
