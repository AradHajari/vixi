// School admin console + guardians (docs/education/CONTRACT.md §2.6). Admin routes use the enterprise permission guard
// (`hooks.requirePermission`, sets req.org) with `edu.school.admin`, and only answer for orgs of kind 'school'.
import { SchoolPolicyPatch } from "@hermes/protocol";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth, orgAuth } from "../lib/auth";
import { forbidden } from "../lib/errors";
import { parse } from "../lib/validate";
import {
  guardianDigestPreview, guardianSummaries, inviteGuardian, listGuardians, removeGuardian, resendGuardian, schoolAudit, schoolClasses,
  schoolExport, schoolOverview, schoolPeople, setUnder13, updateSchoolPolicy, verifyGuardian,
} from "../services/edu/school";

const Id = z.string().uuid();

export function eduSchoolRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const guard = hooks.requirePermission("edu.school.admin");
  /** requirePermission + the org must be a school. */
  const admin = {
    preHandler: async (req: FastifyRequest, reply: Parameters<typeof guard>[1]) => {
      await guard(req, reply);
      if (orgAuth(req).org.kind !== "school") throw forbidden("School tools need a school organization");
    },
  };
  const org = (req: FastifyRequest) => orgAuth(req).org;
  const me = (req: FastifyRequest) => userAuth(req).user.id;

  app.get("/v1/edu/school", admin, async (req) => schoolOverview(ctx, org(req), orgAuth(req).role));

  app.patch("/v1/edu/school/policy", admin, async (req) => {
    const b = parse(SchoolPolicyPatch, req.body);
    return { policy: await updateSchoolPolicy(ctx, org(req), { userId: me(req), actor: `device:${userAuth(req).deviceId}` }, b) };
  });

  app.get("/v1/edu/school/classes", admin, async (req) => schoolClasses(ctx, org(req)));
  app.get<{ Querystring: { q?: string } }>("/v1/edu/school/teachers", admin, async (req) => schoolPeople(ctx, org(req), "teachers", req.query.q?.slice(0, 100)));
  app.get<{ Querystring: { q?: string } }>("/v1/edu/school/students", admin, async (req) => schoolPeople(ctx, org(req), "students", req.query.q?.slice(0, 100)));
  app.patch<{ Params: { id: string } }>("/v1/edu/school/students/:id", admin, async (req) => {
    const userId = parse(Id, req.params.id);
    const b = parse(z.object({ under13: z.boolean() }), req.body);
    await setUnder13(ctx, org(req), me(req), userId, b.under13);
    const all = await schoolPeople(ctx, org(req), "students");
    return all.find((p) => p.userId === userId)!;
  });
  app.get<{ Querystring: { limit?: string } }>("/v1/edu/school/audit", admin, async (req) => schoolAudit(ctx, org(req), Number(req.query.limit ?? 50) || 50));
  app.get("/v1/edu/school/export", admin, async (req, reply) => {
    reply.header("cache-control", "no-store").header("content-disposition", `attachment; filename="${org(req).slug}-tavix-export.json"`);
    return schoolExport(ctx, org(req));
  });

  // ── guardians ──
  app.get("/v1/edu/school/guardians", admin, async (req) => listGuardians(ctx, org(req)));
  app.post("/v1/edu/school/guardians", { ...admin, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const b = parse(z.object({ studentId: Id, email: z.string().trim().toLowerCase().email().max(254) }), req.body);
    return reply.status(201).send(await inviteGuardian(ctx, org(req), me(req), b.studentId, b.email));
  });
  app.post<{ Params: { id: string } }>("/v1/edu/school/guardians/:id/resend", admin, async (req) => resendGuardian(ctx, org(req), me(req), parse(Id, req.params.id)));
  app.delete<{ Params: { id: string } }>("/v1/edu/school/guardians/:id", admin, async (req, reply) => {
    await removeGuardian(ctx, org(req), me(req), parse(Id, req.params.id));
    return reply.status(204).send();
  });
  app.get<{ Params: { id: string } }>("/v1/edu/school/guardians/:id/digest", admin, async (req) => guardianDigestPreview(ctx, org(req), parse(Id, req.params.id)));

  // Guardian side (any signed-in person; the link decides).
  app.post("/v1/edu/guardians/verify", { preHandler: hooks.requireUser, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const b = parse(z.object({ token: z.string().min(16).max(200) }), req.body);
    return verifyGuardian(ctx, userAuth(req).user, b.token);
  });
  app.get("/v1/edu/guardian/summary", { preHandler: hooks.requireUser }, async (req) => guardianSummaries(ctx, me(req)));
}
