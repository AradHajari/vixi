// Software-factory projects (docs/proposals/FACTORY-API.md): /v1/projects*, PUT /v1/sessions/:id/project, instance read + memory write.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth, instanceAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import * as ps from "../services/projects";
import { inheritFork } from "../services/session-fork";
import { workspacesForSessions } from "../services/workspaces";
import { codingReady, disabledAgents } from "../services/coding-agents";

const Id = z.string().uuid();
const SessionId = z.string().min(1).max(200);

export function projectRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const user = { preHandler: hooks.requireUser };
  const uid = (req: FastifyRequest) => userAuth(req).user.id;
  const pid = (req: FastifyRequest) => parse(Id, (req.params as { id: string }).id);

  app.get("/v1/projects", user, async (req, reply) => {
    const q = parse(z.object({ archived: z.enum(["0", "1", "true", "false"]).optional() }), req.query ?? {});
    reply.header("cache-control", "no-store");
    return { projects: await ps.listProjects(ctx, uid(req), { archived: q.archived === "1" || q.archived === "true" }) };
  });
  app.post("/v1/projects", user, async (req) => ({ project: await ps.createProject(ctx, uid(req), parse(ps.CreateBody, req.body ?? {})) }));
  app.post("/v1/projects/import-github", user, async (req) => ps.importGithub(ctx, uid(req), parse(ps.ImportBody, req.body)));
  app.post<{ Params: { sessionId: string } }>("/v1/projects/scratch/:sessionId/promote", user, async (req) =>
    ps.promoteScratch(ctx, uid(req), parse(SessionId, req.params.sessionId), parse(ps.PromoteBody, req.body ?? {})));
  app.get("/v1/projects/:id", user, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { project: await ps.getProject(ctx, uid(req), pid(req)) };
  });
  app.patch("/v1/projects/:id", user, async (req) => ({ project: await ps.patchProject(ctx, uid(req), pid(req), parse(ps.PatchBody, req.body)) }));
  app.delete("/v1/projects/:id", user, async (req) => ps.deleteProject(ctx, uid(req), pid(req)));
  app.post("/v1/projects/:id/repos", user, async (req) => ({ project: await ps.addRepo(ctx, uid(req), pid(req), parse(ps.RepoBody, req.body)) }));
  app.patch<{ Params: { id: string; repoId: string } }>("/v1/projects/:id/repos/:repoId", user, async (req) =>
    ({ project: await ps.patchRepo(ctx, uid(req), pid(req), parse(Id, req.params.repoId), parse(ps.RepoPatch, req.body)) }));
  app.delete<{ Params: { id: string; repoId: string } }>("/v1/projects/:id/repos/:repoId", user, async (req) =>
    ({ project: await ps.removeRepo(ctx, uid(req), pid(req), parse(Id, req.params.repoId)) }));
  app.get("/v1/projects/:id/memory", user, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { memory: await ps.getMemory(ctx, uid(req), pid(req)) };
  });
  app.put("/v1/projects/:id/memory", user, async (req) => {
    const b = parse(ps.MemoryBody, req.body);
    return { memory: await ps.setMemory(ctx, uid(req), pid(req), b.text, b.expectedVersion, "user") };
  });
  app.post("/v1/projects/:id/memory/detect", user, async (req) => {
    const b = parse(z.object({ text: z.string().min(1).max(ps.MEMORY_MAX) }), req.body);
    return { memory: await ps.setMemory(ctx, uid(req), pid(req), b.text, undefined, "detect") };
  });
  app.get("/v1/projects/:id/approvals", user, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { approvals: await ps.listApprovals(ctx, uid(req), pid(req)) };
  });
  app.post("/v1/projects/:id/approvals", user, async (req) => ({ approval: await ps.addApproval(ctx, uid(req), pid(req), parse(ps.ApprovalBody, req.body), "user") }));
  app.delete<{ Params: { id: string; approvalId: string } }>("/v1/projects/:id/approvals/:approvalId", user, async (req) =>
    ps.deleteApproval(ctx, uid(req), pid(req), parse(Id, req.params.approvalId)));
  app.get("/v1/projects/:id/chats", user, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { chats: await ps.listChats(ctx, uid(req), pid(req)) };
  });
  app.put<{ Params: { id: string; sessionId: string } }>("/v1/projects/:id/chats/:sessionId/worktree", user, async (req) =>
    ps.recordWorktree(ctx, uid(req), pid(req), parse(SessionId, req.params.sessionId), parse(ps.WorktreeBody, req.body)));
  app.post("/v1/projects/:id/clone-result", user, async (req) => ps.cloneResult(ctx, uid(req), pid(req), parse(ps.CloneResult, req.body)));
  app.put<{ Params: { sessionId: string } }>("/v1/sessions/:sessionId/project", user, async (req) =>
    ps.setSessionProject(ctx, uid(req), parse(SessionId, req.params.sessionId), parse(ps.AssignBody, req.body)));
  // "Fork chat from here": the new chat joins its parent's workspace and project (idempotent; the sidecar's first report does the same).
  app.put<{ Params: { sessionId: string } }>("/v1/sessions/:sessionId/inherit", user, async (req) => {
    const child = parse(SessionId, req.params.sessionId);
    const { from } = parse(z.object({ from: SessionId }), req.body);
    const r = await inheritFork(ctx, uid(req), child, from);
    return { sessionId: child, workspace: (await workspacesForSessions(ctx, uid(req), [child])).get(child) ?? null, project: r.project };
  });

  // ── instance (agent): read + memory write only ──
  const inst = { preHandler: hooks.requireInstance };
  const iuid = (req: FastifyRequest) => instanceAuth(req).userId;
  app.get("/internal/instance/projects", inst, async (req) => ({ projects: await ps.listProjects(ctx, iuid(req)) }));
  app.get("/internal/instance/projects/context", inst, async (req) => {
    const q = parse(z.object({ session: SessionId.optional() }), req.query ?? {});
    const h = req.headers["x-vixi-session"];
    const session = q.session ?? (typeof h === "string" && h.trim() ? h.trim().slice(0, 200) : null);
    const base = session ? await ps.contextForSession(ctx, iuid(req), session) : { project: null, chat: null, memory: null };
    // account-wide switch (Settings > Coding agents): an agent switched off there is refused even where a project allows it
    // and the agents any chat may delegate to: connected (installed + signed in on the paired computer) and not switched off
    return { ...base, disabledAgents: await disabledAgents(ctx, iuid(req)), codingReady: await codingReady(ctx, iuid(req)) };
  });
  // "Allow for project": the plugin records the pattern after the person picked it on the card (add only; removal is the person's, in project home)
  app.post("/internal/instance/projects/:id/approvals", inst, async (req) => ({ approval: await ps.addApproval(ctx, iuid(req), pid(req), parse(ps.ApprovalBody, req.body), "agent") }));
  app.put("/internal/instance/projects/:id/memory", inst, async (req) => {
    const b = parse(ps.MemoryBody, req.body);
    return { memory: await ps.setMemory(ctx, iuid(req), pid(req), b.text, b.expectedVersion, "agent") };
  });
}
