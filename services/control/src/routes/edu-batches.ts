// Personal grading batches (docs/education/CONTRACT.md §2.9): create/list, the results summary for the chat card,
// grade and feedback exports, and LMS work through the teacher's own login (import + pass back). Everything else
// (rubric, bulk, grading, review) is the assignment routes in edu-classes.ts, which accept a batch's owner.
import type { LmsProvider } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import { assignments, submissions } from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { forbidden, invalid, notFound } from "../lib/errors";
import { parse } from "../lib/validate";
import { assignmentRole, isStaff } from "../services/edu/access";
import {
  batchDto, batchSummary, feedbackDoc, feedbackPageHtml, gradesCsv, importLmsWork, listBatches, lmsWork, passbackBatch,
} from "../services/edu/batches";
import { AssignmentInput, createAssignment } from "../services/edu/classwork";
import { gradesFor, rubricFor } from "../services/edu/grading";
import { esc } from "../services/edu/export";
import { htmlToPdf } from "../services/edu/pdf";
import { assertNotGuardianOnly } from "../services/edu/school";

const Id = z.string().uuid();
const id = (v: unknown) => parse(Id, v);
const Provider = z.enum(["classroom", "canvas"]);
export const BatchInput = z.object({
  title: z.string().trim().min(1).max(200), kind: z.enum(["written", "quiz", "essay"]), instructionsMd: z.string().max(40_000).default(""),
  points: z.number().min(0).max(100_000).optional(), questions: AssignmentInput.shape.questions,
});
const fileName = (s: string) => s.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "export";

export function eduBatchRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  const uid = (req: FastifyRequest) => userAuth(req).user.id;

  /** Staff of the assignment (a batch: its creator); 404 otherwise. */
  async function staffAssignment(assignmentId: string, userId: string) {
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, assignmentId));
    if (!a || !isStaff(await assignmentRole(ctx.db, a, userId))) throw notFound("Assignment not found");
    return a;
  }

  app.post("/v1/edu/assignments", auth, async (req, reply) => {
    const b = parse(BatchInput, req.body);
    await assertNotGuardianOnly(ctx.db, uid(req)); // school guardians are read-only
    const a = await createAssignment(ctx, null, uid(req), { ...b, questions: b.questions ?? [] });
    return reply.status(201).send(await batchDto(ctx, a));
  });

  app.get<{ Querystring: { personal?: string } }>("/v1/edu/assignments", auth, async (req) => {
    if (req.query.personal !== "1" && req.query.personal !== "true") throw invalid("Use ?personal=1 (class assignments are listed per class)");
    return listBatches(ctx, uid(req));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/assignments/:id/summary", auth, async (req) => batchSummary(ctx, await staffAssignment(id(req.params.id), uid(req)), uid(req)));

  app.post<{ Params: { id: string } }>("/v1/edu/assignments/:id/passback", { preHandler: hooks.requireUser, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const a = await staffAssignment(id(req.params.id), uid(req));
    if (a.classId) throw invalid("Class assignments pass grades back on release ({lms:true})");
    const b = parse(z.object({ submissionIds: z.array(Id).min(1).max(1000).optional() }), req.body ?? {});
    return passbackBatch(ctx, a, uid(req), b.submissionIds);
  });

  // ── exports ──
  app.get<{ Params: { id: string } }>("/v1/edu/assignments/:id/grades.csv", auth, async (req, reply) => {
    const a = await staffAssignment(id(req.params.id), uid(req));
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${fileName(a.title)}-grades.csv"`)
      .header("cache-control", "private, no-store").send(await gradesCsv(ctx, a));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/assignments/:id/feedback.pdf", { preHandler: hooks.requireUser, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const a = await staffAssignment(id(req.params.id), uid(req));
    const subs = (await ctx.db.select().from(submissions).where(eq(submissions.assignmentId, a.id)).orderBy(submissions.studentName)).filter((s) => s.status !== "missing");
    const [grades, rubric] = await Promise.all([gradesFor(ctx.db, subs.map((s) => s.id)), rubricFor(ctx.db, a.id)]);
    const pages: string[] = [];
    for (const s of subs) pages.push(await feedbackPageHtml(await feedbackDoc(ctx, a, s, { grades: grades.filter((g) => g.submissionId === s.id), rubric }), a.title));
    if (!pages.length) pages.push(`<!doctype html><html><body><h1>${esc(a.title)}</h1><p>No student work yet.</p></body></html>`);
    return reply.header("content-type", "application/pdf").header("content-disposition", `attachment; filename="${fileName(a.title)}-feedback.pdf"`)
      .header("cache-control", "private, no-store").send(await htmlToPdf(pages));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/submissions/:id/feedback.pdf", auth, async (req, reply) => {
    const [s] = await ctx.db.select().from(submissions).where(eq(submissions.id, id(req.params.id)));
    const [a] = s ? await ctx.db.select().from(assignments).where(eq(assignments.id, s.assignmentId)) : [];
    const staff = a ? isStaff(await assignmentRole(ctx.db, a, uid(req))) : false;
    if (!s || !a || (!staff && s.studentId !== uid(req))) throw notFound("Submission not found");
    if (!staff && s.status !== "released" && s.status !== "returned") throw forbidden("Grades are not released yet");
    const d = await feedbackDoc(ctx, a, s);
    return reply.header("content-type", "application/pdf").header("content-disposition", `attachment; filename="${fileName(`${a.title} ${d.studentName}`)}-feedback.pdf"`)
      .header("cache-control", "private, no-store").send(await htmlToPdf([await feedbackPageHtml(d, a.title)]));
  });

  // ── LMS through the teacher's own login ──
  app.get<{ Params: { provider: string; courseId: string } }>("/v1/edu/lms/:provider/courses/:courseId/work", auth, async (req) =>
    lmsWork(ctx, uid(req), parse(Provider, req.params.provider) as LmsProvider, parse(z.string().trim().min(1).max(200), req.params.courseId)));

  app.post<{ Params: { provider: string } }>("/v1/edu/lms/:provider/import", { preHandler: hooks.requireUser, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const provider = parse(Provider, req.params.provider) as LmsProvider;
    const b = parse(z.object({ courseId: z.string().trim().min(1).max(200), workId: z.string().trim().min(1).max(200) }), req.body);
    const r = await importLmsWork(ctx, uid(req), provider, b.courseId, b.workId);
    return reply.status(201).send(await batchDto(ctx, r.batch));
  });
}
