// Instance → control endpoints for swarms (docs/SWARM.md §10). Auth: `Instance <token>`; the caller is the instance's
// user. The gateway-side plugin reaches them through the agent socket (work_proxy.py POST_ROUTES):
//   /work/swarm/teammate-task  → POST /internal/swarm/teammate-task   (run member asks a teammate; Work plan)
//   /work/workflows/from-run   → POST /internal/workflows/from-run    (chat tool run_save_workflow)
import { FromRunBody, hasPermission, RunRef, type Role } from "@hermes/protocol";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { instanceAuth } from "../lib/auth";
import { forbidden, HttpError } from "../lib/errors";
import { activeMembership } from "../lib/org";
import { parse } from "../lib/validate";
import { assertPersonCaller, createTeammateMemberTask, createWorkflowFromRun, RUN_ID, workOnly } from "../services/swarm";
import { workflowDto } from "../services/workflows/store";

export const TeammateTaskBody = z.object({
  teammate: z.string().trim().min(1).max(200),
  runId: z.string().regex(RUN_ID, "a run id like run_0123456789ab"),
  memberId: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(8000),
  title: z.string().trim().max(200).optional(),
  /** The mailbox message id (makes retries idempotent). */
  messageId: z.union([z.string().max(80), z.number().int()]).nullable().optional(),
  runRef: RunRef.default({}),
  tainted: z.boolean().default(false),
});

export function internalSwarmRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const inst = { preHandler: hooks.requireInstance };
  const uid = (req: FastifyRequest) => instanceAuth(req).userId;
  const actor = (req: FastifyRequest) => `instance:${instanceAuth(req).id}`;

  app.post("/internal/swarm/teammate-task", inst, async (req, reply) => {
    const b = parse(TeammateTaskBody, req.body);
    const m = await activeMembership(ctx.db, uid(req));
    if (!m) throw new HttpError(403, "upgrade_required", "Teammates are part of Vixi AI for Work.", { reason: "work_only" });
    const r = await createTeammateMemberTask(ctx, { userId: uid(req), orgId: m.org.id, actor: actor(req) }, { ...b, runRef: b.runRef as Record<string, unknown> });
    return reply.status(r.created ? 201 : 200).send({ taskId: r.task.id, status: r.task.status, teammate: { id: r.teammate.userId, name: r.teammate.name }, created: r.created });
  });

  app.post("/internal/workflows/from-run", inst, async (req, reply) => {
    const b = parse(FromRunBody, req.body);
    const m = await activeMembership(ctx.db, uid(req));
    if (!m) throw workOnly();
    const role = m.membership.role as Role;
    if (!hasPermission(role, "workflows.create")) throw forbidden("Your role can't create workflows");
    await assertPersonCaller(ctx, uid(req));
    const r = await createWorkflowFromRun(ctx, { userId: uid(req), deviceId: instanceAuth(req).id, orgId: m.org.id, role }, b, { actor: actor(req) });
    return reply.status(201).send({ workflow: workflowDto(ctx, r.workflow, true), estimate: r.estimate, url: r.url });
  });
}
