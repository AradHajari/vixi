// Workflows API (CONTRACT §2 "Workflows"; E2.4/E2.5): CRUD + versions, compile, estimate, runs (live/dry), replay,
// file upload for questionnaire runs, starter kits, and the public webhook trigger.
import { randomUUID } from "node:crypto";
import {
  CompileBody, CreateWorkflowBody, FromKitBody, FromRunBody, hasPermission, PatchWorkflowBody, ReplayBody, RollbackBody, RunBody, WorkflowFileBody, type Role, type WorkflowGraph,
} from "@hermes/protocol";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Ctx } from "../context";
import { agents, workflowRuns, workflows } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth } from "../lib/auth";
import { forbidden, HttpError, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { agentDto } from "../services/agents";
import { activeMembership } from "../lib/org";
import { assertPersonCaller, createWorkflowFromRun, workOnly } from "../services/swarm";
import { writeAudit } from "../services/audit";
import { compileWorkflow } from "../services/workflows/compile";
import { wdeps } from "../services/workflows/deps";
import { DEFAULT_EXEC, executeRun, runDto, startRun, type StartResult } from "../services/workflows/engine";
import { estimateGraph } from "../services/workflows/estimate";
import { createFromKit } from "../services/workflows/kits";
import {
  assertManageWorkflow, createWorkflow, getWorkflow, listVersions, patchWorkflow, rollback, rotateHookSecret, versionOf, workflowDto,
} from "../services/workflows/store";
import { onWebhook } from "../services/workflows/triggers";
import { callerOf, pathId } from "./agents";

const MAX_UPLOAD = 10 * 1024 * 1024;

export function workflowRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const member = { preHandler: hooks.requireOrg };
  const perm = (p: string) => ({ preHandler: hooks.requirePermission(p) });
  const read = perm("workflows.read");
  type P = { Params: { id: string } };

  const startResponse = async (res: StartResult, mode: "live" | "dry", reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (res.refused) {
      return reply.status(res.refused.code === "budget" ? 402 : 409).send({ error: { code: res.refused.code === "budget" ? "over_cap" : "conflict", message: res.refused.message }, run: runDto(res.run) });
    }
    if (mode === "dry") {
      const run = (await executeRun(ctx, res.run.id, { ...DEFAULT_EXEC, workerId: `dry-${randomUUID()}` })) ?? res.run;
      const wouldDo = Object.entries(run.steps).filter(([, s]) => s.dryRun && s.wouldDo).map(([nodeId, s]) => ({ nodeId, wouldDo: s.wouldDo, policy: s.policy ?? null }));
      return reply.status(200).send({ dryRun: true, run: runDto(run), wouldDo });
    }
    return reply.status(res.created ? 202 : 200).send(runDto(res.run));
  };

  // Reading workflows, runs, their outputs and files needs workflows.read (members and up; not guests or free viewer seats).
  app.get("/v1/workflows", read, async (req) => {
    const rows = await ctx.db.select().from(workflows).where(eq(workflows.orgId, orgAuth(req).org.id)).orderBy(desc(workflows.updatedAt));
    const c = callerOf(req);
    return { workflows: rows.map((w) => workflowDto(ctx, w, w.ownerId === c.userId)) };
  });
  app.post("/v1/workflows", perm("workflows.create"), async (req, reply) => {
    const w = await createWorkflow(ctx, callerOf(req), parse(CreateWorkflowBody, req.body));
    return reply.status(201).send(workflowDto(ctx, w, true));
  });
  // "Save as workflow" from a swarm run (docs/SWARM.md §10). Personal users (no org) get 403 upgrade_required/work_only.
  app.post("/v1/workflows/from-run", { preHandler: hooks.requireUser }, async (req, reply) => {
    const b = parse(FromRunBody, req.body);
    const m = await activeMembership(ctx.db, userAuth(req).user.id);
    if (!m) throw workOnly();
    const role = m.membership.role as Role;
    if (!hasPermission(role, "workflows.create")) throw forbidden("Your role can't do this (needs workflows.create)");
    await assertPersonCaller(ctx, userAuth(req).user.id);
    const r = await createWorkflowFromRun(ctx, { userId: userAuth(req).user.id, deviceId: userAuth(req).deviceId, orgId: m.org.id, role }, b, { actor: `device:${userAuth(req).deviceId}` });
    return reply.status(201).send({ workflow: workflowDto(ctx, r.workflow, true), estimate: r.estimate, url: r.url });
  });
  app.post("/v1/workflows/compile", { preHandler: hooks.requirePermission("workflows.create"), config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const b = parse(CompileBody, req.body);
    let tools: string[] | null = null;
    if (b.agentId) {
      const [a] = await ctx.db.select().from(agents).where(and(eq(agents.userId, b.agentId), eq(agents.orgId, orgAuth(req).org.id)));
      if (!a) throw invalid("Unknown teammate");
      tools = a.tools;
    }
    return compileWorkflow(ctx, { orgId: orgAuth(req).org.id, userId: userAuth(req).user.id, description: b.description, agentTools: tools });
  });
  app.get<P & { Querystring: { version?: string } }>("/v1/workflows/:id", read, async (req) => {
    const w = await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"));
    const c = callerOf(req);
    const dto = workflowDto(ctx, w, w.ownerId === c.userId);
    if (req.query.version) {
      const v = await versionOf(ctx, w, Number(req.query.version));
      return { ...dto, version: Number(req.query.version), name: v.name, graph: v.graph, budgetCentsRun: v.budgetCentsRun };
    }
    return dto;
  });
  app.patch<P>("/v1/workflows/:id", member, async (req) => {
    const w = await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"));
    return workflowDto(ctx, await patchWorkflow(ctx, callerOf(req), w, parse(PatchWorkflowBody, req.body)), true);
  });
  app.get<P>("/v1/workflows/:id/versions", read, async (req) => ({ versions: await listVersions(ctx, await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"))) }));
  app.post<P>("/v1/workflows/:id/rollback", member, async (req) => {
    const w = await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"));
    return workflowDto(ctx, await rollback(ctx, callerOf(req), w, parse(RollbackBody, req.body).version), true);
  });
  app.post<P>("/v1/workflows/:id/hook-secret", member, async (req) => {
    const w = await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"));
    return workflowDto(ctx, await rotateHookSecret(ctx, callerOf(req), w), true);
  });
  app.get<P>("/v1/workflows/:id/estimate", read, async (req) => {
    const w = await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"));
    return { ...estimateGraph(w.graph as WorkflowGraph), budgetCentsRun: w.budgetCentsRun };
  });

  // ---- runs
  // Dry runs too: their reads are real and run with the workflow's credentials.
  app.post<P>("/v1/workflows/:id/runs", read, async (req, reply) => {
    const w = await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"));
    const b = parse(RunBody, req.body);
    assertManageWorkflow(callerOf(req), w);
    const res = await startRun(ctx, w, { payload: b.payload, mode: b.mode, manual: true, triggeredBy: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}` });
    return startResponse(res, b.mode, reply);
  });
  app.get<P & { Querystring: { limit?: string } }>("/v1/workflows/:id/runs", read, async (req) => {
    const w = await getWorkflow(ctx, orgAuth(req).org.id, pathId(req.params.id, "Workflow"));
    const rows = await ctx.db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, w.id)).orderBy(desc(workflowRuns.createdAt)).limit(Math.min(Number(req.query.limit) || 50, 200));
    return { runs: rows.map(runDto) };
  });
  const loadRun = async (orgId: string, id: string) => {
    const [r] = await ctx.db.select().from(workflowRuns).where(and(eq(workflowRuns.id, pathId(id, "Run")), eq(workflowRuns.orgId, orgId)));
    if (!r) throw notFound("Run not found");
    return r;
  };
  app.get<P>("/v1/runs/:id", read, async (req) => runDto(await loadRun(orgAuth(req).org.id, req.params.id)));
  app.post<P>("/v1/runs/:id/replay", read, async (req, reply) => {
    const r = await loadRun(orgAuth(req).org.id, req.params.id);
    const w = await getWorkflow(ctx, r.orgId, r.workflowId);
    const b = parse(ReplayBody, req.body);
    const mode = b.mode ?? r.mode;
    assertManageWorkflow(callerOf(req), w);
    const res = await startRun(ctx, w, { payload: (r.triggerPayload as Record<string, unknown>) ?? {}, mode, version: r.version, replayOf: r.id, tainted: r.tainted, manual: true, triggeredBy: userAuth(req).user.id, actor: `device:${userAuth(req).deviceId}` });
    return startResponse(res, mode, reply);
  });

  // ---- files (questionnaires in, completed copies out)
  app.post("/v1/workflows/files", { preHandler: hooks.requirePermission("workflows.create"), bodyLimit: 15 * 1024 * 1024 }, async (req, reply) => {
    const b = parse(WorkflowFileBody, req.body);
    const bytes = new Uint8Array(Buffer.from(b.contentBase64, "base64"));
    if (!bytes.length || bytes.length > MAX_UPLOAD) throw invalid("Files must be between 1 byte and 10 MB");
    const fileId = `${orgAuth(req).org.id}/workflows/uploads/${randomUUID()}/${b.filename.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
    const mime = b.mime ?? "application/octet-stream";
    await wdeps(ctx).blobs.putBlob(fileId, bytes, mime);
    await writeAudit(ctx.db, { userId: userAuth(req).user.id, orgId: orgAuth(req).org.id, actor: `device:${userAuth(req).deviceId}`, action: "workflow.file.upload", target: fileId, meta: { size: bytes.length, filename: b.filename } });
    return reply.status(201).send({ fileId, filename: b.filename, mime, size: bytes.length });
  });
  app.get<{ Querystring: { fileId?: string } }>("/v1/workflows/files", read, async (req, reply) => {
    const key = String(req.query.fileId ?? "");
    if (!key.startsWith(`${orgAuth(req).org.id}/workflows/`) || key.includes("..")) throw notFound("File not found");
    const b = await wdeps(ctx).blobs.getBlob(key);
    if (!b) throw notFound("File not found");
    reply.header("cache-control", "no-store").header("content-type", b.mime).header("content-disposition", `attachment; filename="${key.split("/").pop()!.replace(/"/g, "")}"`);
    return reply.send(Buffer.from(b.bytes));
  });

  // ---- starter kits
  app.post("/v1/agents/from-kit", perm("agents.create"), async (req, reply) => {
    const c = callerOf(req);
    if (!hasPermission(c.role, "workflows.create")) throw forbidden("You can't create workflows");
    const r = await createFromKit(ctx, c, parse(FromKitBody, req.body));
    return reply.status(201).send({ agent: agentDto(r.agent), workflows: r.workflows, missingConnections: r.missingConnections });
  });

  // ---- public webhook trigger: raw body (for HMAC), rate limited per workflow
  void app.register(async (inst) => {
    inst.removeContentTypeParser("application/json");
    inst.addContentTypeParser(["application/json", "text/plain", "application/x-www-form-urlencoded"], { parseAs: "string", bodyLimit: 1024 * 1024 }, (_r, body, done) => done(null, String(body ?? "")));
    inst.post<{ Params: { workflowId: string; secret: string } }>("/hooks/w/:workflowId/:secret", {
      config: { rateLimit: { max: 60, timeWindow: "1 minute", keyGenerator: (r) => `wfhook:${(r.params as { workflowId?: string }).workflowId ?? r.ip}` } },
    }, async (req, reply) => {
      if (!/^[0-9a-f-]{36}$/i.test(req.params.workflowId) || req.params.secret.length > 200) throw notFound("Not found");
      const res = await onWebhook(ctx, { workflowId: req.params.workflowId, secret: req.params.secret, rawBody: typeof req.body === "string" ? req.body : "", headers: req.headers });
      if (!res) throw new HttpError(409, "conflict", "This workflow isn't active");
      if (res.refused) return reply.status(res.refused.code === "budget" ? 402 : 409).send({ error: { code: "conflict", message: res.refused.message }, runId: res.run.id });
      return reply.status(202).send({ runId: res.run.id, duplicate: !res.created });
    });
  });
}
