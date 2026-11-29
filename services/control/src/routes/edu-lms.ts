// LMS routes (docs/education/CONTRACT.md §2.5): connection status, course list, class link, sync and the roster.
// Publish {lms:true} and release {lms:true} live with the assignment routes (edu-classes.ts).
import type { LmsCourse, LmsProvider } from "@hermes/protocol";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { parse } from "../lib/validate";
import { requireClass } from "../services/edu/access";
import { classDto } from "../services/edu/classwork";
import { linkClass, rosterFor, runDto, syncClass } from "../services/edu/lms";
import { lmsStatus } from "../services/lms";
import { classSchoolPolicy } from "../services/edu/school";

const Provider = z.enum(["classroom", "canvas"]);
const id = (v: unknown) => parse(z.string().uuid(), v);

export function eduLmsRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  const uid = (req: FastifyRequest) => userAuth(req).user.id;

  app.get("/v1/edu/lms/status", auth, async (req) => lmsStatus(ctx, uid(req)));

  app.get<{ Params: { provider: string } }>("/v1/edu/lms/:provider/courses", auth, async (req): Promise<LmsCourse[]> => {
    const provider = parse(Provider, req.params.provider) as LmsProvider;
    const courses = await (await ctx.edu.lms(uid(req), provider)).courses();
    return courses.map((c) => ({
      id: c.id, name: c.name, ...(c.section ? { section: c.section } : {}), ...(c.studentCount !== undefined ? { students: c.studentCount } : {}), url: c.url,
    }));
  });

  app.post<{ Params: { id: string } }>("/v1/edu/classes/:id/lms/link", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { teacher: true });
    const b = parse(z.object({ provider: Provider, courseId: z.string().trim().min(1).max(200) }), req.body);
    return classDto(await linkClass(ctx, cls, uid(req), b), "teacher", undefined, await classSchoolPolicy(ctx.db, cls));
  });

  app.post<{ Params: { id: string } }>("/v1/edu/classes/:id/lms/sync", { preHandler: hooks.requireUser, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { teacher: true });
    const b = parse(z.object({ kinds: z.array(z.enum(["roster", "coursework", "submissions"])).min(1).max(3).default(["roster"]) }), req.body);
    return { runs: (await syncClass(ctx, cls, uid(req), b.kinds)).map(runDto) };
  });

  app.get<{ Params: { id: string } }>("/v1/edu/classes/:id/lms/roster", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { staff: true });
    return rosterFor(ctx, cls.id);
  });
}
