// Workspaces (docs/handoffs/workspaces-contract.md A): public /v1/workspaces*, PUT /v1/sessions/:id/workspace,
// /v1/workspace-suggestions*, and the instance's /internal/instance/workspaces* (requireInstance; the calling chat from
// header `x-vixi-session`, else body.sessionId, as the time routes).
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth, instanceAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import * as ws from "../services/workspaces";

const SessionIdParam = z.string().min(1).max(200);
const Assign = z.object({ workspaceId: z.string().uuid().nullable() });

export function workspaceRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  ws.wireWorkspaces();
  const user = { preHandler: hooks.requireUser };
  const uid = (req: FastifyRequest) => userAuth(req).user.id;
  const me: ws.Actor = { kind: "user" };

  app.get("/v1/workspaces", user, async (req, reply) => {
    const q = parse(z.object({ archived: z.enum(["0", "1", "true", "false"]).optional() }), req.query ?? {});
    reply.header("cache-control", "no-store");
    return { workspaces: await ws.listWorkspaces(ctx, uid(req), { archived: q.archived === "1" || q.archived === "true" }) };
  });
  app.post("/v1/workspaces", user, async (req) => ({ workspace: await ws.createWorkspace(ctx, uid(req), parse(ws.CreateBody, req.body), me) }));
  app.get<{ Params: { id: string } }>("/v1/workspaces/:id", user, async (req, reply) => {
    reply.header("cache-control", "no-store");
    return { workspace: await ws.getDetail(ctx, uid(req), req.params.id) };
  });
  app.patch<{ Params: { id: string } }>("/v1/workspaces/:id", user, async (req) => ({ workspace: await ws.patchWorkspace(ctx, uid(req), req.params.id, parse(ws.PatchBody, req.body)) }));
  app.delete<{ Params: { id: string } }>("/v1/workspaces/:id", user, async (req) => ws.deleteWorkspace(ctx, uid(req), req.params.id));
  app.put<{ Params: { id: string } }>("/v1/workspaces/:id/brief", user, async (req) => {
    const b = parse(z.object({ brief: ws.BriefInput, expectedVersion: z.number().int().min(1).optional() }), req.body);
    return { workspace: await ws.setBrief(ctx, uid(req), req.params.id, b.brief, b.expectedVersion, me) };
  });
  app.post<{ Params: { id: string } }>("/v1/workspaces/:id/brief/revert", user, async (req) => {
    const b = parse(z.object({ version: z.number().int().min(1) }), req.body);
    return { workspace: await ws.revertBrief(ctx, uid(req), req.params.id, b.version, me) };
  });
  app.get<{ Params: { id: string } }>("/v1/workspaces/:id/brief/versions", user, async (req) => ({ versions: await ws.briefVersions(ctx, uid(req), req.params.id) }));
  app.put<{ Params: { sessionId: string } }>("/v1/sessions/:sessionId/workspace", user, async (req) =>
    ws.setSessionWorkspace(ctx, uid(req), parse(SessionIdParam, req.params.sessionId), parse(Assign, req.body).workspaceId, "user"));
  app.get("/v1/workspace-suggestions", user, async (req, reply) => {
    const q = parse(z.object({ session: SessionIdParam.optional() }), req.query ?? {});
    reply.header("cache-control", "no-store");
    return { suggestions: await ws.listSuggestions(ctx, uid(req), q.session) };
  });
  app.post<{ Params: { sessionId: string } }>("/v1/workspace-suggestions/:sessionId/accept", user, async (req) => {
    const o = parse(z.object({ name: z.string().trim().min(1).max(80).optional(), emoji: z.string().trim().max(16).optional() }), req.body ?? {});
    return { workspace: await ws.acceptSuggestion(ctx, uid(req), req.params.sessionId, o) };
  });
  app.post<{ Params: { sessionId: string } }>("/v1/workspace-suggestions/:sessionId/dismiss", user, async (req) => ws.dismissSuggestion(ctx, uid(req), req.params.sessionId));

  // ── instance (agent) ──
  const inst = { preHandler: hooks.requireInstance };
  const iuid = (req: FastifyRequest) => instanceAuth(req).userId;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
  const agent = (req: FastifyRequest): ws.Actor => {
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    return { kind: "agent", sessionId: str(req.headers["x-vixi-session"]) ?? str(b.sessionId) };
  };

  app.get("/internal/instance/workspaces", inst, async (req) => ({ workspaces: await ws.listForInstance(ctx, iuid(req)) }));
  app.get("/internal/instance/workspaces/context", inst, async (req) => {
    const q = parse(z.object({ session: SessionIdParam.optional() }), req.query ?? {});
    const session = q.session ?? str(req.headers["x-vixi-session"]);
    if (!session) return { workspace: null, recentUnassigned: [] };
    return ws.contextForSession(ctx, iuid(req), session);
  });
  app.post("/internal/instance/workspaces", inst, async (req) => {
    const b = parse(ws.CreateBody, req.body);
    return { workspace: await ws.createWorkspace(ctx, iuid(req), b, agent(req)) };
  });
  app.get<{ Params: { id: string } }>("/internal/instance/workspaces/:id", inst, async (req) => ({ workspace: await ws.getDetail(ctx, iuid(req), req.params.id) }));
  app.post<{ Params: { sessionId: string } }>("/internal/instance/sessions/:sessionId/workspace", inst, async (req) => {
    const b = parse(Assign.extend({ addedBy: z.enum(["agent", "auto"]).default("agent") }), req.body);
    return ws.setSessionWorkspace(ctx, iuid(req), parse(SessionIdParam, req.params.sessionId), b.workspaceId, b.addedBy);
  });
  app.patch<{ Params: { id: string } }>("/internal/instance/workspaces/:id/brief", inst, async (req) =>
    ({ workspace: await ws.patchBrief(ctx, iuid(req), req.params.id, parse(ws.BriefMerge, req.body), agent(req)) }));
  app.put<{ Params: { id: string; sessionId: string } }>("/internal/instance/workspaces/:id/log/:sessionId", inst, async (req) =>
    ({ entry: await ws.upsertLog(ctx, iuid(req), req.params.id, parse(SessionIdParam, req.params.sessionId), parse(ws.LogBody, req.body)) }));
  app.post("/internal/instance/workspace-suggestions", inst, async (req) => ({ suggestion: await ws.createSuggestion(ctx, iuid(req), parse(ws.SuggestionBody, req.body)) }));
}
