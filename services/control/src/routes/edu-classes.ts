// Classes and assignments API (docs/education/CONTRACT.md §2.2). Students never see unreleased grades, expected
// answers or the rubric; non-members get 404.
import { type EduEvent, JOIN_CODE_RE, type ReleaseResult, partialPatch } from "@hermes/protocol";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context";
import {
  assignments, blobs, captureItems, captureSessions, classes, classMaterials, classMembers, gradingJobs, questionGrades,
  regradeRequests, rubricItems, submissions, users, memberships,
} from "../db/schema";
import type { AuthHooks } from "../lib/auth";
import { userAuth } from "../lib/auth";
import { conflict, forbidden, HttpError, invalid, notFound, schoolsOnly } from "../lib/errors";
import { parse } from "../lib/validate";
import { assignmentRole, classRole, isStaff, requireClass } from "../services/edu/access";
import { bulkDraft } from "../services/edu/bulk";
import {
  AssignmentInput, assignmentDto, ClassInput, classDto, confirmDraft, createAssignment, createClass, DraftInput, GradePatch,
  gradeDto, handGrade, patchGrade, publishAssignment, releaseSubmissions, replaceRubric, rotateJoinCode, RubricPut, rubricDto,
  submissionDto, teacherIds, updateAssignment,
} from "../services/edu/classwork";
import { assignmentQuestions, gradesFor, rescoreQuestion, rubricFor } from "../services/edu/grading";
import { classInsights } from "../services/edu/insights";
import { buildTemplatePdf } from "../services/edu/pdf";
import { lmsHttpError, type PassbackOutcome, passbackGrades, publishToLms } from "../services/edu/lms";
import { logEvent } from "../services/edu/progress";
import { LmsError } from "../services/lms";
import { writeAudit } from "../services/audit";
import {
  assertCanCreateClass, assertNotGuardianOnly, assertNotLocked, canJoinClass, canJoinWithCode, SCHOOL_INVITE_ONLY_MESSAGE, canUseClasses, classSchoolPolicy, ensureClassSpace, indexMaterial, rosterChanged,
  schoolMembership, schoolPolicies, schoolPolicyOf, unindexMaterial,
} from "../services/edu/school";

const Id = z.string().uuid();
const id = (v: unknown) => parse(Id, v);

export const jobDto = (j: typeof gradingJobs.$inferSelect) => ({
  id: j.id, assignmentId: j.assignmentId, status: j.status, total: j.total, done: j.done, failed: j.failed, error: j.error,
  scope: j.scope, startedAt: j.startedAt?.toISOString() ?? null, finishedAt: j.finishedAt?.toISOString() ?? null, createdAt: j.createdAt.toISOString(),
});

export function eduClassRoutes(app: FastifyInstance, ctx: Ctx, hooks: AuthHooks) {
  const auth = { preHandler: hooks.requireUser };
  const now = () => new Date(ctx.clock.now());
  const uid = (req: FastifyRequest) => userAuth(req).user.id;
  const actorOf = (req: FastifyRequest) => `device:${userAuth(req).deviceId}`;
  /**
   * Classes are Vixi AI for schools unless EDU_CLASSES_ENABLED=1 (everyone): school-org members create classes and a
   * school's classes are joinable; anything else is 403 schools_only (services/edu/school.ts canUseClasses/canJoinClass).
   */
  const envOn = () => ctx.env.EDU_CLASSES_ENABLED;

  /**
   * The assignment and the caller's role in its class; students only see published/closed ones. A personal batch
   * (no class) is its creator's alone (teacher role); anyone else gets 404.
   */
  async function loadAssignment(assignmentId: string, userId: string, o: { staff?: boolean } = {}) {
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, assignmentId));
    if (!a) throw notFound("Assignment not found");
    const role = await assignmentRole(ctx.db, a, userId);
    if (!role || (!isStaff(role) && a.status === "draft")) throw notFound("Assignment not found");
    if (o.staff && !isStaff(role)) throw forbidden("Teachers only");
    return { a, role };
  }

  // ── classes ────────────────────────────────────────────────────────────────
  app.get("/v1/edu/classes", auth, async (req) => {
    const rows = await ctx.db.select({ c: classes, role: classMembers.role }).from(classMembers).innerJoin(classes, eq(classes.id, classMembers.classId))
      .where(and(eq(classMembers.userId, uid(req)), eq(classMembers.status, "active"), isNull(classes.archivedAt))).orderBy(desc(classes.createdAt));
    if (!rows.length) return [];
    const ids = sql.join(rows.map((r) => sql`${r.c.id}::uuid`), sql`, `);
    const counts = await ctx.db.execute<{ id: string; students: number; assignments: number; to_grade: number }>(sql`
      select c.id,
        (select count(*)::int from class_members m where m.class_id = c.id and m.role = 'student' and m.status = 'active') as students,
        (select count(*)::int from assignments a where a.class_id = c.id) as assignments,
        (select count(*)::int from submissions s join assignments a on a.id = s.assignment_id where a.class_id = c.id and s.status in ('submitted','graded')) as to_grade
      from classes c where c.id in (${ids})`);
    const byId = new Map(counts.map((r) => [r.id, r]));
    const schools = await schoolPolicies(ctx.db, rows.map((r) => r.c.orgId));
    return rows.map((r) => {
      const n = byId.get(r.c.id);
      return classDto(r.c, r.role, isStaff(r.role) && n ? { students: n.students, assignments: n.assignments, toGrade: n.to_grade } : undefined, r.c.orgId ? schools.get(r.c.orgId) : null);
    });
  });

  app.post("/v1/edu/classes", auth, async (req, reply) => {
    const b = parse(ClassInput, req.body);
    // In a school org the class belongs to the school: teachers/admins only, school defaults + locks, a class space.
    const school = await schoolMembership(ctx.db, uid(req));
    if (!canUseClasses({ envOn: envOn(), school })) throw schoolsOnly();
    if (!school) return reply.status(201).send(classDto(await createClass(ctx, uid(req), b), "teacher"));
    assertCanCreateClass(school);
    const policy = schoolPolicyOf(school.org);
    assertNotLocked(policy, b.policy);
    const cls = await createClass(ctx, uid(req), b, { orgId: school.org.id, policy });
    await ensureClassSpace(ctx, cls);
    await writeAudit(ctx.db, { userId: uid(req), orgId: school.org.id, actor: actorOf(req), action: "edu.class.create", target: cls.id, meta: { name: cls.name } });
    return reply.status(201).send(classDto(cls, "teacher", undefined, policy));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/classes/:id", auth, async (req) => {
    const { cls, role } = await requireClass(ctx.db, id(req.params.id), uid(req));
    return classDto(cls, role, undefined, await classSchoolPolicy(ctx.db, cls));
  });

  app.patch<{ Params: { id: string } }>("/v1/edu/classes/:id", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { teacher: true });
    const b = parse(partialPatch(ClassInput).extend({ archived: z.boolean().optional() }), req.body);
    const { archived, policy, ...rest } = b;
    const school = await classSchoolPolicy(ctx.db, cls);
    assertNotLocked(school, policy);
    const [row] = await ctx.db.update(classes).set({
      ...rest, ...(policy ? { policy: { ...cls.policy, ...policy } } : {}), ...(archived !== undefined ? { archivedAt: archived ? now() : null } : {}),
    }).where(eq(classes.id, cls.id)).returning();
    if (school && policy) await writeAudit(ctx.db, { userId: uid(req), orgId: cls.orgId, actor: actorOf(req), action: "edu.class.policy", target: cls.id, meta: { policy } });
    return classDto(row!, "teacher", undefined, school);
  });

  app.delete<{ Params: { id: string } }>("/v1/edu/classes/:id", auth, async (req, reply) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { teacher: true });
    if (cls.ownerId !== uid(req)) throw forbidden("Only the class owner can delete it");
    await ctx.db.update(classes).set({ archivedAt: now(), joinEnabled: false }).where(eq(classes.id, cls.id));
    return reply.status(204).send();
  });

  app.post<{ Params: { id: string } }>("/v1/edu/classes/:id/join-code/rotate", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { teacher: true });
    if (!canJoinClass({ envOn: envOn(), cls })) throw schoolsOnly();
    return { joinCode: await rotateJoinCode(ctx, cls.id) };
  });

  app.post("/v1/edu/join", { preHandler: hooks.requireUser, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const b = parse(z.object({ code: z.string().max(20) }), req.body);
    await assertNotGuardianOnly(ctx.db, uid(req));
    const code = b.code.toUpperCase().replace(/[\s-]/g, "");
    if (!JOIN_CODE_RE.test(code)) throw notFound("No class with that code");
    const [cls] = await ctx.db.select().from(classes).where(eq(classes.joinCode, code));
    if (!cls || !cls.joinEnabled || cls.archivedAt) throw notFound("No class with that code");
    if (!canJoinClass({ envOn: envOn(), cls })) throw schoolsOnly();
    const [m] = await ctx.db.select().from(classMembers).where(and(eq(classMembers.classId, cls.id), eq(classMembers.userId, uid(req))));
    const [orgM] = cls.orgId ? await ctx.db.select({ u: memberships.userId }).from(memberships).where(and(eq(memberships.orgId, cls.orgId), eq(memberships.userId, uid(req)), eq(memberships.status, "active"))) : [];
    if (!canJoinWithCode({ cls, isOrgMember: !!orgM, memberStatus: m?.status })) throw new HttpError(403, "school_invite_only", SCHOOL_INVITE_ONLY_MESSAGE);
    const school = await classSchoolPolicy(ctx.db, cls);
    if (m?.status === "active") return classDto(cls, m.role, undefined, school);
    await enroll(req, cls, m, "join_code");
    return classDto(cls, m?.role ?? "student", undefined, school);
  });

  /** The person joins (a join code, or accepting a teacher's invite): active, plus a "missing" row per published assignment. */
  async function enroll(req: FastifyRequest, cls: typeof classes.$inferSelect, m: typeof classMembers.$inferSelect | undefined, via: string) {
    const t = now();
    if (m) await ctx.db.update(classMembers).set({ status: "active", role: m.role === "teacher" ? "teacher" : m.role, joinedAt: t }).where(and(eq(classMembers.classId, cls.id), eq(classMembers.userId, uid(req))));
    else await ctx.db.insert(classMembers).values({ classId: cls.id, userId: uid(req), role: "student", status: "active", joinedAt: t, createdAt: t });
    const open = await ctx.db.select({ id: assignments.id }).from(assignments).where(and(eq(assignments.classId, cls.id), eq(assignments.status, "published")));
    for (const a of open) {
      const [have] = await ctx.db.select({ id: submissions.id }).from(submissions).where(and(eq(submissions.assignmentId, a.id), eq(submissions.studentId, uid(req))));
      if (!have) await ctx.db.insert(submissions).values({ assignmentId: a.id, studentId: uid(req), studentName: userAuth(req).user.name, status: "missing", createdAt: t });
    }
    await rosterChanged(ctx, cls, { action: "edu.roster.add", userIds: [uid(req)], by: uid(req), actor: actorOf(req), via });
  }

  /** Classes a teacher invited this person to: they join only when they accept (POST .../invite/accept). */
  app.get("/v1/edu/invites", auth, async (req) => {
    const rows = await ctx.db.select({ c: classes, role: classMembers.role }).from(classMembers).innerJoin(classes, eq(classes.id, classMembers.classId))
      .where(and(eq(classMembers.userId, uid(req)), eq(classMembers.status, "invited"), isNull(classes.archivedAt))).orderBy(desc(classMembers.createdAt));
    return rows.map((r) => ({ classId: r.c.id, name: r.c.name, role: r.role }));
  });
  app.post<{ Params: { id: string; answer: string } }>("/v1/edu/classes/:id/invite/:answer", auth, async (req, reply) => {
    const answer = parse(z.enum(["accept", "decline"]), req.params.answer);
    await assertNotGuardianOnly(ctx.db, uid(req));
    const [row] = await ctx.db.select({ c: classes, m: classMembers }).from(classMembers).innerJoin(classes, eq(classes.id, classMembers.classId))
      .where(and(eq(classMembers.classId, id(req.params.id)), eq(classMembers.userId, uid(req)), eq(classMembers.status, "invited")));
    if (!row || row.c.archivedAt) throw notFound("No invite to this class");
    if (answer === "decline") {
      await ctx.db.update(classMembers).set({ status: "removed" }).where(and(eq(classMembers.classId, row.c.id), eq(classMembers.userId, uid(req)), eq(classMembers.status, "invited")));
      return reply.status(204).send();
    }
    await enroll(req, row.c, row.m, "invite");
    return classDto(row.c, row.m.role, undefined, await classSchoolPolicy(ctx.db, row.c));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/classes/:id/members", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { staff: true });
    const rows = await ctx.db.select({ m: classMembers, name: users.name, email: users.email }).from(classMembers).innerJoin(users, eq(users.id, classMembers.userId))
      .where(eq(classMembers.classId, cls.id));
    return rows.filter((r) => r.m.status !== "removed").map((r) => ({ userId: r.m.userId, name: r.name, email: r.email, role: r.m.role, status: r.m.status, joinedAt: r.m.joinedAt?.toISOString() ?? null }));
  });

  /** Existing accounts are invited (they see it in GET /v1/edu/invites and join when they accept); other addresses are
   *  returned as `pending` (they join with the code). Nobody is enrolled without their own yes. */
  app.post<{ Params: { id: string } }>("/v1/edu/classes/:id/invites", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { teacher: true });
    if (!canJoinClass({ envOn: envOn(), cls })) throw schoolsOnly();
    const b = parse(z.object({ emails: z.array(z.string().trim().toLowerCase().email()).min(1).max(200), role: z.enum(["student", "ta"]).default("student") }), req.body);
    const found = await ctx.db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.email, b.emails));
    const t = now();
    const invited: string[] = [];
    for (const u of found) {
      const [m] = await ctx.db.select().from(classMembers).where(and(eq(classMembers.classId, cls.id), eq(classMembers.userId, u.id)));
      if (m?.role === "teacher" || m?.status === "active") continue;
      if (m) await ctx.db.update(classMembers).set({ role: b.role, status: "invited", createdAt: t }).where(and(eq(classMembers.classId, cls.id), eq(classMembers.userId, u.id)));
      else await ctx.db.insert(classMembers).values({ classId: cls.id, userId: u.id, role: b.role, status: "invited", createdAt: t });
      invited.push(u.id);
    }
    if (invited.length) await writeAudit(ctx.db, { userId: uid(req), orgId: cls.orgId, actor: actorOf(req), action: "edu.roster.invite", target: cls.id, meta: { userIds: invited } });
    const have = new Set(found.map((u) => u.email.toLowerCase()));
    return { invited, pending: b.emails.filter((e) => !have.has(e)), joinCode: cls.joinCode };
  });

  app.delete<{ Params: { id: string; userId: string } }>("/v1/edu/classes/:id/members/:userId", auth, async (req, reply) => {
    const classId = id(req.params.id), target = id(req.params.userId);
    const { cls, role } = await requireClass(ctx.db, classId, uid(req));
    if (target !== uid(req) && role !== "teacher") throw forbidden("Teachers only");
    if (target === cls.ownerId) throw conflict("The class owner can't be removed");
    const r = await ctx.db.update(classMembers).set({ status: "removed" }).where(and(eq(classMembers.classId, classId), eq(classMembers.userId, target))).returning();
    if (!r.length) throw notFound("Member not found");
    await rosterChanged(ctx, cls, { action: "edu.roster.remove", userIds: [target], by: uid(req), actor: actorOf(req), via: target === uid(req) ? "left" : "removed" });
    return reply.status(204).send();
  });

  // ── materials ──────────────────────────────────────────────────────────────
  const materialDto = (m: typeof classMaterials.$inferSelect) => ({ id: m.id, classId: m.classId, title: m.title, kind: m.kind, ref: m.ref, published: m.published, sourceId: m.sourceId, createdAt: m.createdAt.toISOString(), ...(m.kind === "file" && m.ref.startsWith("edu/") ? { url: ctx.blobs.signedUrl(m.ref) } : {}) });
  app.get<{ Params: { id: string } }>("/v1/edu/classes/:id/materials", auth, async (req) => {
    const { cls, role } = await requireClass(ctx.db, id(req.params.id), uid(req));
    const rows = await ctx.db.select().from(classMaterials).where(isStaff(role) ? eq(classMaterials.classId, cls.id) : and(eq(classMaterials.classId, cls.id), eq(classMaterials.published, true))).orderBy(desc(classMaterials.createdAt));
    return rows.map(materialDto);
  });
  app.post<{ Params: { id: string } }>("/v1/edu/classes/:id/materials", auth, async (req, reply) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { staff: true });
    const b = parse(z.object({ title: z.string().trim().min(1).max(200), kind: z.enum(["file", "url", "drive"]), ref: z.string().trim().min(1).max(2000), published: z.boolean().default(false) }), req.body);
    if (b.kind === "file" && b.ref.startsWith("edu/")) {
      const [bl] = await ctx.db.select().from(blobs).where(eq(blobs.key, b.ref));
      if (!bl || bl.ownerId !== uid(req)) throw notFound("Blob not found");
    }
    const [m] = await ctx.db.insert(classMaterials).values({ classId: cls.id, ...b, createdAt: now() }).returning();
    // School classes: published files are indexed into the class space (two-key retrieval for members only).
    return reply.status(201).send(materialDto(m!.published ? await indexMaterial(ctx, m!, uid(req)) : m!));
  });
  app.patch<{ Params: { id: string } }>("/v1/edu/materials/:id", auth, async (req) => {
    const [m] = await ctx.db.select().from(classMaterials).where(eq(classMaterials.id, id(req.params.id)));
    if (!m) throw notFound("Material not found");
    await requireClass(ctx.db, m.classId, uid(req), { staff: true });
    const b = parse(z.object({ published: z.boolean().optional(), title: z.string().trim().min(1).max(200).optional() }), req.body);
    let [row] = await ctx.db.update(classMaterials).set(b).where(eq(classMaterials.id, m.id)).returning();
    if (row!.published && (!m.published || b.title !== undefined)) row = await indexMaterial(ctx, row!, uid(req));
    else if (!row!.published && m.published) row = await unindexMaterial(ctx, row!);
    return materialDto(row!);
  });

  // ── assignments ────────────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>("/v1/edu/classes/:id/assignments", auth, async (req) => {
    const { cls, role } = await requireClass(ctx.db, id(req.params.id), uid(req));
    const rows = await ctx.db.select().from(assignments).where(eq(assignments.classId, cls.id)).orderBy(sql`${assignments.dueAt} asc nulls last`, desc(assignments.createdAt));
    const visible = isStaff(role) ? rows : rows.filter((a) => a.status !== "draft");
    if (isStaff(role)) return visible.map((a) => assignmentDto(a, true));
    const mine = visible.length ? await ctx.db.select().from(submissions).where(and(inArray(submissions.assignmentId, visible.map((a) => a.id)), eq(submissions.studentId, uid(req)))) : [];
    return visible.map((a) => {
      const s = mine.find((x) => x.assignmentId === a.id);
      return { ...assignmentDto(a, false), submission: s ? { id: s.id, status: s.status, total: s.status === "released" ? s.total : null, late: s.late } : null };
    });
  });

  app.post<{ Params: { id: string } }>("/v1/edu/classes/:id/assignments", auth, async (req, reply) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { staff: true });
    const b = parse(AssignmentInput, req.body);
    assertNotLocked(await classSchoolPolicy(ctx.db, cls), b.policy);
    return reply.status(201).send(assignmentDto(await createAssignment(ctx, cls.id, uid(req), b), true));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/assignments/:id", auth, async (req) => {
    const { a, role } = await loadAssignment(id(req.params.id), uid(req));
    return assignmentDto(a, isStaff(role));
  });

  app.patch<{ Params: { id: string } }>("/v1/edu/assignments/:id", auth, async (req) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    const b = parse(partialPatch(AssignmentInput).extend({ status: z.enum(["draft", "published", "closed"]).optional() }), req.body);
    if (b.status === "published" && a.status !== "published") throw invalid("Use POST /edu/assignments/:id/publish");
    if (b.policy && a.classId) { const [c] = await ctx.db.select().from(classes).where(eq(classes.id, a.classId)); if (c) assertNotLocked(await classSchoolPolicy(ctx.db, c), b.policy); }
    return assignmentDto(await updateAssignment(ctx, a, uid(req), b), true);
  });

  app.delete<{ Params: { id: string } }>("/v1/edu/assignments/:id", auth, async (req, reply) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    await ctx.db.delete(assignments).where(eq(assignments.id, a.id));
    return reply.status(204).send();
  });

  app.post<{ Params: { id: string } }>("/v1/edu/assignments/:id/publish", auth, async (req) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    const b = parse(z.object({ lms: z.boolean().optional() }), req.body);
    let row = await publishAssignment(ctx, a, { userId: uid(req) });
    if (!b.lms) return { ...assignmentDto(row, true), lmsStatus: null };
    const r = await publishToLms(ctx, row, uid(req));
    row = r.assignment;
    return { ...assignmentDto(row, true), lmsStatus: r.status, ...(r.error ? { lmsError: r.error } : {}) };
  });

  app.get<{ Params: { id: string } }>("/v1/edu/assignments/:id/template.pdf", auth, async (req, reply) => {
    const { a, role } = await loadAssignment(id(req.params.id), uid(req));
    const qs = await assignmentQuestions(ctx.db, a);
    const { pdf, regions } = await buildTemplatePdf(a.title, qs.map((q) => ({ ...q, prompt_md: q.prompt_md })));
    // Record answer regions on the assignment (teachers only; used to map scanned pages to questions).
    if (a.questions.length && a.questions.some((q) => !q.region) && isStaff(role)) {
      await ctx.db.update(assignments).set({ questions: a.questions.map((q) => (q.region ? q : { ...q, region: regions[q.id] })) }).where(eq(assignments.id, a.id));
    }
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${a.title.replace(/[^\w\- ]+/g, "").slice(0, 60) || "assignment"}.pdf"`).send(pdf);
  });

  // ── rubric ─────────────────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>("/v1/edu/assignments/:id/rubric", auth, async (req) => {
    const { a, role } = await loadAssignment(id(req.params.id), uid(req));
    // Students may read it once their own submission is released (contract §2.2); 403 before.
    if (!isStaff(role)) {
      const [mine] = await ctx.db.select({ status: submissions.status }).from(submissions).where(and(eq(submissions.assignmentId, a.id), eq(submissions.studentId, uid(req))));
      if (!mine || (mine.status !== "released" && mine.status !== "returned")) throw forbidden("The rubric is shown once your work is returned");
    }
    return { items: (await rubricFor(ctx.db, a.id)).map(rubricDto) };
  });
  app.put<{ Params: { id: string } }>("/v1/edu/assignments/:id/rubric", auth, async (req) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    return replaceRubric(ctx, a, parse(RubricPut, req.body).items);
  });
  app.patch<{ Params: { id: string } }>("/v1/edu/rubric-items/:id", auth, async (req) => {
    const [item] = await ctx.db.select().from(rubricItems).where(eq(rubricItems.id, id(req.params.id)));
    if (!item) throw notFound("Rubric item not found");
    await loadAssignment(item.assignmentId, uid(req), { staff: true });
    const b = parse(z.object({ label: z.string().trim().min(1).max(200).optional(), points: z.number().min(-1000).max(1000).optional(), description: z.string().max(2000).optional(), kind: z.enum(["deduction", "credit"]).optional() }), req.body);
    const [row] = await ctx.db.update(rubricItems).set({ ...b, updatedAt: now() }).where(eq(rubricItems.id, item.id)).returning();
    const affected = b.points !== undefined || b.kind !== undefined ? await rescoreQuestion(ctx.db, item.assignmentId, item.questionId) : 0;
    return { item: rubricDto(row!), affected };
  });

  // ── submissions ────────────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>("/v1/edu/assignments/:id/submissions", auth, async (req) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    const rows = await ctx.db.select().from(submissions).where(eq(submissions.assignmentId, a.id)).orderBy(submissions.studentName);
    const grades = await gradesFor(ctx.db, rows.map((r) => r.id));
    return {
      assignment: assignmentDto(a, true), questions: await assignmentQuestions(ctx.db, a), rubric: (await rubricFor(ctx.db, a.id)).map(rubricDto),
      submissions: rows.map((s) => submissionDto(ctx, s, grades.filter((g) => g.submissionId === s.id))),
    };
  });

  app.post<{ Params: { id: string } }>("/v1/edu/assignments/:id/submissions", auth, async (req, reply) => {
    const u = uid(req);
    const { a, role } = await loadAssignment(id(req.params.id), u);
    if (role !== "student") throw forbidden("Only students submit");
    if (a.status !== "published") throw conflict("This assignment is closed");
    const b = parse(z.object({
      pages: z.array(z.object({ blob: z.string().max(200), questionIds: z.array(z.string().max(40)).max(200).default([]) })).max(60).optional(),
      textMd: z.string().max(200_000).optional(), captureSessionId: Id.optional(),
    }), req.body);
    const t = now();
    const pages: { blob: string; w: number; h: number; questionIds: string[] }[] = [];
    if (b.pages?.length) {
      const rows = await ctx.db.select().from(blobs).where(and(inArray(blobs.key, b.pages.map((p) => p.blob)), eq(blobs.ownerId, u), isNull(blobs.deletedAt)));
      for (const p of b.pages) {
        const r = rows.find((x) => x.key === p.blob);
        if (!r || !r.mime.startsWith("image/")) throw notFound(`Page image not found: ${p.blob}`);
        pages.push({ blob: r.key, w: r.width ?? 0, h: r.height ?? 0, questionIds: p.questionIds });
      }
    }
    let captureIds: string[] = [];
    if (b.captureSessionId) {
      const [cs] = await ctx.db.select().from(captureSessions).where(and(eq(captureSessions.id, b.captureSessionId), eq(captureSessions.userId, u)));
      if (!cs) throw notFound("Capture session not found");
      const items = await ctx.db.select().from(captureItems).where(and(eq(captureItems.sessionId, cs.id), isNull(captureItems.consumedAt))).orderBy(captureItems.ord);
      for (const it of items) pages.push({ blob: it.blobKey, w: it.w, h: it.h, questionIds: [] });
      captureIds = items.map((i) => i.id); // marked consumed only once the submission is accepted (below)
    }
    if (!pages.length && !b.textMd?.trim()) throw invalid("Nothing to submit");
    const policy = { ...(a.classId ? (await ctx.db.select({ p: classes.policy }).from(classes).where(eq(classes.id, a.classId)))[0]?.p : undefined), ...a.policy };
    const late = !!a.dueAt && t.getTime() > a.dueAt.getTime() + (policy.lateGraceMinutes ?? 0) * 60_000;
    const [existing] = await ctx.db.select().from(submissions).where(and(eq(submissions.assignmentId, a.id), eq(submissions.studentId, u)));
    if (existing && !["missing", "submitted", "returned"].includes(existing.status)) throw conflict("Already being graded");
    // A submission refused above (nothing to submit, already being graded) must leave the photos available for the retry.
    if (captureIds.length) await ctx.db.update(captureItems).set({ consumedAt: t }).where(inArray(captureItems.id, captureIds));
    const values = { status: "submitted" as const, source: b.captureSessionId ? "capture" as const : "tavix" as const, submittedAt: t, late, pages, textMd: b.textMd ?? null, total: null };
    let row;
    if (existing) {
      await ctx.db.delete(questionGrades).where(eq(questionGrades.submissionId, existing.id));
      [row] = await ctx.db.update(submissions).set(values).where(eq(submissions.id, existing.id)).returning();
    } else [row] = await ctx.db.insert(submissions).values({ assignmentId: a.id, studentId: u, studentName: userAuth(req).user.name, createdAt: t, ...values }).returning();
    await logEvent(ctx.db, { userId: u, kind: "submission", at: t, classId: a.classId, payload: { assignmentId: a.id, submissionId: row!.id, pages: pages.length, late } });
    return reply.status(201).send(submissionDto(ctx, row!, null));
  });

  app.post<{ Params: { id: string } }>("/v1/edu/assignments/:id/bulk", auth, async (req) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    const b = parse(z.object({
      blobs: z.array(z.union([z.string().max(200), z.object({ key: z.string().max(200), filename: z.string().max(300).optional() })])).min(1).max(200),
      split: z.enum(["per_file", "pages_per_student"]), pagesPerStudent: z.number().int().min(1).max(50).optional(), matchBy: z.enum(["name_box", "filename"]).default("name_box"),
    }), req.body);
    const items = b.blobs.map((x) => (typeof x === "string" ? { key: x } : x));
    return { draft: await bulkDraft(ctx, a, uid(req), { items, split: b.split, pagesPerStudent: b.pagesPerStudent, matchBy: b.matchBy }) };
  });

  app.post<{ Params: { id: string } }>("/v1/edu/assignments/:id/bulk/confirm", auth, async (req) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    const b = parse(DraftInput, req.body);
    // Page blobs must be the teacher's own uploads (or rendered pages they own).
    const keys = [...new Set(b.draft.flatMap((d) => d.pages.map((p) => p.blob)))];
    const owned = await ctx.db.select({ key: blobs.key }).from(blobs).where(and(inArray(blobs.key, keys), eq(blobs.ownerId, uid(req))));
    if (owned.length !== keys.length) throw notFound("Page image not found");
    const rows = await confirmDraft(ctx, a, b.draft);
    return { submissions: rows.map((s) => submissionDto(ctx, s, [])) };
  });

  // ── grading ────────────────────────────────────────────────────────────────
  app.post<{ Params: { id: string } }>("/v1/edu/assignments/:id/grade", auth, async (req, reply) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    const b = parse(z.object({ submissionIds: z.array(Id).max(1000).optional(), questionIds: z.array(z.string().max(40)).max(200).optional() }), req.body);
    const job = await ctx.edu.grader.createJob(a, uid(req), b);
    return reply.status(202).send(jobDto(job));
  });

  app.get<{ Params: { id: string } }>("/v1/edu/grading-jobs/:id", auth, async (req) => {
    const [j] = await ctx.db.select().from(gradingJobs).where(eq(gradingJobs.id, id(req.params.id)));
    if (!j) throw notFound("Job not found");
    await loadAssignment(j.assignmentId, uid(req), { staff: true }).catch(() => { throw notFound("Job not found"); });
    return jobDto(j);
  });

  async function loadGrade(gradeId: string, userId: string) {
    const [row] = await ctx.db.select({ g: questionGrades, s: submissions }).from(questionGrades).innerJoin(submissions, eq(submissions.id, questionGrades.submissionId)).where(eq(questionGrades.id, gradeId));
    if (!row) throw notFound("Grade not found");
    const { a } = await loadAssignment(row.s.assignmentId, userId, { staff: true }).catch(() => { throw notFound("Grade not found"); });
    return { ...row, a };
  }

  app.patch<{ Params: { id: string } }>("/v1/edu/question-grades/:id", auth, async (req) => {
    const { g, a } = await loadGrade(id(req.params.id), uid(req));
    return gradeDto(await patchGrade(ctx, g, a, uid(req), parse(GradePatch, req.body)));
  });

  // Grading by hand (no AI pass yet: Free plan): the grade row for this submission and question is created by the first edit.
  app.put<{ Params: { id: string; qid: string } }>("/v1/edu/submissions/:id/question-grades/:qid", auth, async (req) => {
    const [s] = await ctx.db.select().from(submissions).where(eq(submissions.id, id(req.params.id)));
    if (!s || s.status === "missing") throw notFound("Submission not found");
    const { a } = await loadAssignment(s.assignmentId, uid(req), { staff: true }).catch(() => { throw notFound("Submission not found"); });
    return gradeDto(await handGrade(ctx, s, a, req.params.qid, uid(req), parse(GradePatch, req.body)));
  });

  app.post<{ Params: { id: string } }>("/v1/edu/question-grades/:id/regrade", auth, async (req, reply) => {
    const { g, a } = await loadGrade(id(req.params.id), uid(req));
    const job = await ctx.edu.grader.createJob(a, uid(req), { submissionIds: [g.submissionId], questionIds: [g.questionId], force: true });
    return reply.status(202).send(jobDto(job));
  });

  app.post<{ Params: { id: string } }>("/v1/edu/assignments/:id/release", auth, async (req) => {
    const { a } = await loadAssignment(id(req.params.id), uid(req), { staff: true });
    if (!a.classId) throw conflict("No student accounts in a personal batch: export or pass back instead.");
    const b = parse(z.object({ submissionIds: z.array(Id).max(1000).optional(), lms: z.boolean().optional() }), req.body);
    const r = await releaseSubmissions(ctx, a, b.submissionIds);
    const [rc] = await ctx.db.select({ orgId: classes.orgId }).from(classes).where(eq(classes.id, a.classId));
    if (rc?.orgId && r.released.length) await writeAudit(ctx.db, { userId: uid(req), orgId: rc.orgId, actor: actorOf(req), action: "edu.release", target: a.id, meta: { classId: a.classId, released: r.released.length, skipped: r.skipped.length } });
    if (!b.lms) return { ...r, lmsStatus: null };
    // Released in Vixi AI whatever the LMS says; passback results ride along (or in error.details on a 409).
    let p: PassbackOutcome;
    try { p = await passbackGrades(ctx, a, uid(req), b.submissionIds); } catch (err) {
      if (!(err instanceof LmsError)) throw err;
      return { ...r, lmsStatus: "failed", lmsError: lmsHttpError(err).message };
    }
    const out: ReleaseResult = { ...r, lmsStatus: p.lmsStatus, ...(p.lms ? { lms: p.lms } : {}) };
    if (p.lms?.status === "not_allowed") throw new HttpError(409, "lms_passback_not_allowed", p.lms.guidance ?? "Grades can't be sent back to this assignment", { ...out });
    return out;
  });

  // ── student views and regrades ─────────────────────────────────────────────
  app.get<{ Params: { id: string } }>("/v1/edu/submissions/:id", auth, async (req) => {
    const [s] = await ctx.db.select().from(submissions).where(eq(submissions.id, id(req.params.id)));
    if (!s) throw notFound("Submission not found");
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, s.assignmentId));
    const role = a ? await assignmentRole(ctx.db, a, uid(req)) : null;
    const staff = isStaff(role);
    if (!a || (!staff && s.studentId !== uid(req))) throw notFound("Submission not found");
    const visible = staff || s.status === "released" || s.status === "returned";
    const grades = visible ? await gradesFor(ctx.db, [s.id]) : null;
    const rubric = visible ? await rubricFor(ctx.db, a.id) : [];
    const applied = new Set(grades?.flatMap((g) => g.appliedItems) ?? []);
    return {
      ...submissionDto(ctx, s, grades), assignment: assignmentDto(a, staff),
      rubric: (staff ? rubric : rubric.filter((r) => applied.has(r.id))).map(rubricDto),
    };
  });

  app.post<{ Params: { id: string } }>("/v1/edu/submissions/:id/regrade-requests", auth, async (req, reply) => {
    const [s] = await ctx.db.select().from(submissions).where(eq(submissions.id, id(req.params.id)));
    if (!s || s.studentId !== uid(req)) throw notFound("Submission not found");
    if (s.status !== "released") throw conflict("Grades are not released yet");
    const b = parse(z.object({ questionId: z.string().max(40), message: z.string().trim().min(1).max(4000) }), req.body);
    const [a] = await ctx.db.select().from(assignments).where(eq(assignments.id, s.assignmentId));
    if (!(await assignmentQuestions(ctx.db, a!)).some((q) => q.id === b.questionId)) throw notFound("Question not found");
    const [open] = await ctx.db.select().from(regradeRequests).where(and(eq(regradeRequests.submissionId, s.id), eq(regradeRequests.questionId, b.questionId), eq(regradeRequests.status, "open")));
    if (open) throw conflict("A regrade request for this question is already open");
    const [r] = await ctx.db.insert(regradeRequests).values({ submissionId: s.id, questionId: b.questionId, studentId: uid(req), message: b.message, createdAt: now() }).returning();
    const ev: EduEvent = { type: "regrade", requestId: r!.id, assignmentId: a!.id };
    for (const t of a!.classId ? await teacherIds(ctx, a!.classId) : [a!.createdBy]) await ctx.events.event(t, "edu", ev);
    return reply.status(201).send(regradeDto(r!));
  });

  const regradeDto = (r: typeof regradeRequests.$inferSelect) => ({
    id: r.id, submissionId: r.submissionId, questionId: r.questionId, studentId: r.studentId, message: r.message, status: r.status,
    responseMd: r.responseMd, resolvedAt: r.resolvedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(),
  });

  app.get<{ Params: { id: string }; Querystring: { status?: string } }>("/v1/edu/classes/:id/regrade-requests", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { staff: true });
    const status = req.query.status ? parse(z.enum(["open", "resolved", "rejected"]), req.query.status) : null;
    const rows = await ctx.db.select({ r: regradeRequests, s: submissions, title: assignments.title }).from(regradeRequests)
      .innerJoin(submissions, eq(submissions.id, regradeRequests.submissionId)).innerJoin(assignments, eq(assignments.id, submissions.assignmentId))
      .where(status ? and(eq(assignments.classId, cls.id), eq(regradeRequests.status, status)) : eq(assignments.classId, cls.id)).orderBy(desc(regradeRequests.createdAt));
    return rows.map((x) => ({ ...regradeDto(x.r), assignmentId: x.s.assignmentId, assignmentTitle: x.title, studentName: x.s.studentName }));
  });

  app.patch<{ Params: { id: string } }>("/v1/edu/regrade-requests/:id", auth, async (req) => {
    const [r] = await ctx.db.select().from(regradeRequests).where(eq(regradeRequests.id, id(req.params.id)));
    if (!r) throw notFound("Request not found");
    const [s] = await ctx.db.select().from(submissions).where(eq(submissions.id, r.submissionId));
    await loadAssignment(s!.assignmentId, uid(req), { staff: true }).catch(() => { throw notFound("Request not found"); });
    const b = parse(z.object({ status: z.enum(["open", "resolved", "rejected"]), responseMd: z.string().max(8000).optional() }), req.body);
    const done = b.status !== "open";
    const [row] = await ctx.db.update(regradeRequests).set({ status: b.status, responseMd: b.responseMd ?? r.responseMd, resolvedBy: done ? uid(req) : null, resolvedAt: done ? now() : null }).where(eq(regradeRequests.id, r.id)).returning();
    return regradeDto(row!);
  });

  // ── insights / practice ────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>("/v1/edu/classes/:id/insights", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { staff: true });
    return classInsights(ctx, cls.id);
  });

  /**
   * Targeted practice. Control has no pathway to start an agent turn yet, so this returns the request as a ready
   * prompt (`prompt`) that the client sends to Vixi in the teacher's chat (the agent then calls make_quiz /
   * make_flashcards + assignment_create). `requested:false` = nothing was generated server-side.
   */
  app.post<{ Params: { id: string } }>("/v1/edu/classes/:id/practice", auth, async (req) => {
    const { cls } = await requireClass(ctx.db, id(req.params.id), uid(req), { staff: true });
    const b = parse(z.object({ topicKeys: z.array(z.string().max(120)).min(1).max(20), studentIds: z.array(Id).max(500).default([]), kind: z.enum(["deck", "quiz"]) }), req.body);
    const roster = new Set((await ctx.db.select({ id: classMembers.userId }).from(classMembers).where(and(eq(classMembers.classId, cls.id), eq(classMembers.role, "student"), eq(classMembers.status, "active")))).map((r) => r.id));
    for (const s of b.studentIds) if (!roster.has(s)) throw invalid(`Not a student of this class: ${s}`);
    const what = b.kind === "deck" ? "a flashcard deck" : "a practice quiz";
    const who = b.studentIds.length ? `${b.studentIds.length} selected student(s)` : "the whole class";
    return { requested: false, kind: b.kind, prompt: `Make ${what} for class "${cls.name}" (class_id ${cls.id}) on: ${b.topicKeys.join(", ")}. Assign it to ${who}${b.studentIds.length ? ` (student ids: ${b.studentIds.join(", ")})` : ""}.` };
  });
}
