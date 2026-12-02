// Classes, assignments, rubric, submissions: schemas, DTOs and the operations shared by /v1/edu and /internal/edu.
import {
  Adjustment, type Assignment, AssignmentQuestion, ClassPolicy, DEFAULT_CLASS_POLICY, type EduClass, type EduEvent, effectiveClassPolicy,
  initialClassPolicy, questionLabel, type SchoolPolicy,
  ItemAnchor, type QuestionGrade, RubricItem, type Submission, partialPatch } from "@hermes/protocol";
import { randomInt } from "node:crypto";
import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context";
import { assignments, classes, classMembers, questionGrades, quizzes, rubricItems, submissions, users } from "../../db/schema";
import { conflict, invalid, notFound } from "../../lib/errors";
import { type ClassRole, type ClassRow, isStaff } from "./access";
import type { DraftEntry } from "./bulk";
import { assignmentQuestions, type AssignmentRow, type GradeRow, refreshSubmission, rescoreQuestion, rubricFor, type RubricRow, scoreFor, type SubmissionRow } from "./grading";
import { logEvent, updateMastery } from "./progress";

export const JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newJoinCode = () => Array.from({ length: 8 }, () => JOIN_ALPHABET[randomInt(0, JOIN_ALPHABET.length)]).join("");

export const ClassInput = z.object({
  name: z.string().trim().min(1).max(120), subject: z.string().trim().max(120).default(""), gradeLevel: z.string().trim().max(40).default(""),
  section: z.string().trim().max(40).default(""), color: z.string().max(32).nullable().optional(), policy: partialPatch(ClassPolicy).optional(),
  joinEnabled: z.boolean().optional(),
});
export const AssignmentInput = z.object({
  title: z.string().trim().min(1).max(200), instructionsMd: z.string().max(40_000).default(""), kind: z.enum(["quiz", "written", "essay"]),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(), points: z.number().min(0).max(100_000).optional(),
  questions: z.array(AssignmentQuestion).max(200).default([]), quizId: z.string().uuid().nullable().optional(),
  policy: partialPatch(ClassPolicy).nullable().optional(),
});
export const RubricPut = z.object({ items: z.array(RubricItem).max(500) });
export const DraftInput = z.object({
  draft: z.array(z.object({
    studentId: z.string().uuid().nullable(), studentName: z.string().max(200).default(""),
    pages: z.array(z.object({ blob: z.string().max(200), w: z.number().int().min(0).default(0), h: z.number().int().min(0).default(0), questionIds: z.array(z.string().max(40)).default([]) })).min(1).max(100),
  })).min(1).max(500),
});
export const GradePatch = z.object({
  appliedItems: z.array(z.string().uuid()).max(100).optional(), adjustments: z.array(Adjustment).max(50).optional(),
  anchors: z.array(ItemAnchor.extend({ itemId: z.string().uuid() })).max(100).optional(),
  feedbackMd: z.string().max(8000).optional(), status: z.enum(["approved", "edited"]),
});

// ── DTOs ───────────────────────────────────────────────────────────────────────
/** `school`: the class's school policy (null/undefined for classes outside a school org); locks are applied here. */
export function classDto(c: ClassRow, role: ClassRole, counts?: EduClass["counts"], school?: SchoolPolicy | null): EduClass {
  const v = effectiveClassPolicy(school ?? null, c.policy);
  return {
    id: c.id, name: c.name, subject: c.subject, gradeLevel: c.gradeLevel, section: c.section, color: c.color, role,
    ...(isStaff(role) ? { joinCode: c.joinCode, joinEnabled: c.joinEnabled } : {}),
    policy: v.policy, lms: c.lms ?? null, ...(counts ? { counts } : {}),
    ...(c.orgId ? { orgId: c.orgId, locks: v.locks } : {}),
  };
}
export function assignmentDto(a: AssignmentRow, staff: boolean): Assignment {
  return {
    id: a.id, classId: a.classId, title: a.title, instructionsMd: a.instructionsMd, kind: a.kind, status: a.status,
    dueAt: a.dueAt?.toISOString() ?? null, points: a.points,
    // Labels are normalised on write; this also fixes rows stored before that ("Q1" → "1").
    questions: (staff ? a.questions : a.questions.map(({ expected_md: _e, ...q }) => q)).map((q) => ({ ...q, label: questionLabel(q.label) })),
    quizId: a.quizId, policy: a.policy ?? null,
    lms: a.lms ? {
      provider: a.lms.provider, id: a.lms.courseWorkId ?? a.lms.assignmentId ?? "",
      ...(a.lms.passback !== undefined ? { passback: a.lms.passback } : {}), ...(a.lms.url !== undefined ? { url: a.lms.url } : {}),
      // Personal LMS imports (§2.9) also expose the course and the provider's own id field.
      ...(a.lms.courseId ? { courseId: a.lms.courseId } : {}), ...(a.lms.courseWorkId ? { courseWorkId: a.lms.courseWorkId } : {}),
      ...(a.lms.assignmentId ? { assignmentId: a.lms.assignmentId } : {}), ...(a.lms.origin ? { origin: a.lms.origin } : {}),
    } : null,
    publishedAt: a.publishedAt?.toISOString() ?? null,
  };
}
export const rubricDto = (r: RubricRow) => ({ id: r.id, questionId: r.questionId, ord: r.ord, label: r.label, points: r.points, description: r.description, kind: r.kind });
export const gradeDto = (g: GradeRow): QuestionGrade => ({
  id: g.id, submissionId: g.submissionId, questionId: g.questionId, score: g.score, max: g.max, status: g.status,
  appliedItems: g.appliedItems, adjustments: g.adjustments, feedbackMd: g.feedbackMd, aiConfidence: g.aiConfidence,
  anchors: g.itemAnchors ?? [],
});
export function submissionDto(ctx: Ctx, s: SubmissionRow, grades: GradeRow[] | null): Submission {
  return {
    id: s.id, assignmentId: s.assignmentId, studentId: s.studentId, studentName: s.studentName, status: s.status, source: s.source,
    submittedAt: s.submittedAt?.toISOString() ?? null, late: s.late,
    pages: s.pages.map((p) => ({ ...p, url: ctx.blobs.signedUrl(p.blob) })), textMd: s.textMd, quizAttemptId: s.quizAttemptId,
    total: grades ? s.total : null, releasedAt: s.releasedAt?.toISOString() ?? null,
    ...(grades ? { grades: grades.map(gradeDto) } : {}),
  };
}

// ── operations ─────────────────────────────────────────────────────────────────
export async function createClass(ctx: Ctx, ownerId: string, b: z.infer<typeof ClassInput>, school?: { orgId: string; policy: SchoolPolicy }): Promise<ClassRow> {
  const t = new Date(ctx.clock.now());
  for (let i = 0; i < 5; i++) {
    try {
      return await ctx.db.transaction(async (tx) => {
        const [c] = await tx.insert(classes).values({
          ownerId, name: b.name, subject: b.subject, gradeLevel: b.gradeLevel, section: b.section, color: b.color ?? null, joinCode: newJoinCode(),
          joinEnabled: b.joinEnabled ?? true, createdAt: t,
          ...(school ? { orgId: school.orgId, policy: initialClassPolicy(school.policy, b.policy) } : { policy: { ...DEFAULT_CLASS_POLICY, ...b.policy } }),
        }).returning();
        await tx.insert(classMembers).values({ classId: c!.id, userId: ownerId, role: "teacher", status: "active", joinedAt: t, createdAt: t });
        return c!;
      });
    } catch (err) {
      if (!String((err as { code?: string }).code ?? err).includes("23505")) throw err;
    }
  }
  throw conflict("Could not allocate a join code");
}

export async function rotateJoinCode(ctx: Ctx, classId: string): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = newJoinCode();
    try { await ctx.db.update(classes).set({ joinCode: code }).where(eq(classes.id, classId)); return code; } catch (err) {
      if (!String((err as { code?: string }).code ?? err).includes("23505")) throw err;
    }
  }
  throw conflict("Could not allocate a join code");
}

/** The caller's own quiz, or one already in this class. */
async function usableQuiz(ctx: Ctx, classId: string | null, quizId: string, userId: string) {
  const [q] = await ctx.db.select().from(quizzes).where(eq(quizzes.id, quizId));
  if (!q || (q.ownerId !== userId && (!classId || q.classId !== classId))) throw notFound("Quiz not found");
  return q;
}

async function attachQuiz(ctx: Ctx, a: AssignmentRow, quizId: string | null | undefined, userId: string) {
  if (!quizId) return;
  const q = await usableQuiz(ctx, a.classId, quizId, userId);
  await ctx.db.update(quizzes).set({ classId: a.classId, assignmentId: a.id }).where(eq(quizzes.id, q.id));
}

/** `classId` null = a personal grading batch (contract §2.9): published at once, owned by `userId`. */
export async function createAssignment(ctx: Ctx, classId: string | null, userId: string, b: z.infer<typeof AssignmentInput>): Promise<AssignmentRow> {
  if (b.kind === "quiz" && !b.quizId) throw invalid("A quiz assignment needs quizId");
  const ids = new Set<string>();
  for (const q of b.questions) { if (ids.has(q.id)) throw invalid(`Duplicate question id ${q.id}`); ids.add(q.id); }
  // Checked before the row exists: an assignment pointing at someone else's quiz would show its answer key.
  if (b.quizId) await usableQuiz(ctx, classId, b.quizId, userId);
  const t = new Date(ctx.clock.now());
  const [a] = await ctx.db.insert(assignments).values({
    classId, createdBy: userId, title: b.title, instructionsMd: b.instructionsMd, kind: b.kind, dueAt: b.dueAt ? new Date(b.dueAt) : null,
    points: 0, questions: b.questions, quizId: b.quizId ?? null, policy: b.policy ?? null, createdAt: t,
    ...(classId ? {} : { status: "published" as const, publishedAt: t }),
  }).returning();
  await attachQuiz(ctx, a!, b.quizId, userId);
  const qs = await assignmentQuestions(ctx.db, a!);
  const points = b.points ?? qs.reduce((s, q) => s + q.points, 0);
  const [row] = await ctx.db.update(assignments).set({ points }).where(eq(assignments.id, a!.id)).returning();
  return row!;
}

export async function updateAssignment(ctx: Ctx, a: AssignmentRow, userId: string, b: Partial<z.infer<typeof AssignmentInput>>): Promise<AssignmentRow> {
  if (b.quizId && b.quizId !== a.quizId) await attachQuiz(ctx, a, b.quizId, userId);
  const { dueAt, ...rest } = b;
  const [row] = await ctx.db.update(assignments).set({ ...rest, ...(dueAt !== undefined ? { dueAt: dueAt ? new Date(dueAt) : null } : {}) }).where(eq(assignments.id, a.id)).returning();
  if (b.points === undefined && b.questions) {
    const qs = await assignmentQuestions(ctx.db, row!);
    const [r2] = await ctx.db.update(assignments).set({ points: qs.reduce((s, q) => s + q.points, 0) }).where(eq(assignments.id, a.id)).returning();
    return r2!;
  }
  return row!;
}

/** Replaces the rubric (ids that exist are updated) and re-scores every graded question. Returns {items, affected}. */
export async function replaceRubric(ctx: Ctx, a: AssignmentRow, items: z.infer<typeof RubricPut>["items"]) {
  const qs = new Set((await assignmentQuestions(ctx.db, a)).map((q) => q.id));
  for (const i of items) if (!qs.has(i.questionId)) throw invalid(`Unknown question ${i.questionId}`);
  const t = new Date(ctx.clock.now());
  await ctx.db.transaction(async (tx) => {
    const existing = new Set((await tx.select({ id: rubricItems.id }).from(rubricItems).where(eq(rubricItems.assignmentId, a.id))).map((r) => r.id));
    const keep: string[] = [];
    for (const [ord, i] of items.entries()) {
      const v = { questionId: i.questionId, ord, label: i.label, points: i.points, description: i.description ?? "", kind: i.kind, updatedAt: t };
      if (i.id && existing.has(i.id)) { keep.push(i.id); await tx.update(rubricItems).set(v).where(eq(rubricItems.id, i.id)); }
      else { const [r] = await tx.insert(rubricItems).values({ assignmentId: a.id, createdAt: t, ...v }).returning(); keep.push(r!.id); }
    }
    await tx.delete(rubricItems).where(keep.length ? and(eq(rubricItems.assignmentId, a.id), notInArray(rubricItems.id, keep)) : eq(rubricItems.assignmentId, a.id));
  });
  let affected = 0;
  for (const q of qs) affected += await rescoreQuestion(ctx.db, a.id, q);
  return { items: (await rubricFor(ctx.db, a.id)).map(rubricDto), affected };
}

/** Publishes in Vixi AI: missing-work rows for active students and "assigned" events. The LMS copy is lms.ts. */
export async function publishAssignment(ctx: Ctx, a: AssignmentRow, _o: { userId: string }): Promise<AssignmentRow> {
  if (a.status === "published") return a;
  const t = new Date(ctx.clock.now());
  const [row] = await ctx.db.update(assignments).set({ status: "published", publishedAt: a.publishedAt ?? t }).where(eq(assignments.id, a.id)).returning();
  const classId = a.classId;
  if (!classId) return row!; // a personal batch has no students
  const students = await ctx.db.select({ id: users.id, name: users.name }).from(classMembers).innerJoin(users, eq(users.id, classMembers.userId))
    .where(and(eq(classMembers.classId, classId), eq(classMembers.role, "student"), eq(classMembers.status, "active")));
  const have = new Set((await ctx.db.select({ s: submissions.studentId }).from(submissions).where(eq(submissions.assignmentId, a.id))).map((r) => r.s));
  const missing = students.filter((s) => !have.has(s.id));
  if (missing.length) await ctx.db.insert(submissions).values(missing.map((s) => ({ assignmentId: a.id, studentId: s.id, studentName: s.name, status: "missing" as const, createdAt: t })));
  for (const s of students) {
    const ev: EduEvent = { type: "assigned", assignmentId: a.id, classId };
    await ctx.events.event(s.id, "edu", ev);
  }
  return row!;
}

/** Creates or replaces submissions from a confirmed bulk draft (source upload). */
export async function confirmDraft(ctx: Ctx, a: AssignmentRow, draft: z.infer<typeof DraftInput>["draft"]) {
  const t = new Date(ctx.clock.now());
  // A personal batch (no class) has no roster: every row keeps the name read from the page or file.
  const roster = new Map(a.classId ? (await ctx.db.select({ id: users.id, name: users.name }).from(classMembers).innerJoin(users, eq(users.id, classMembers.userId))
    .where(and(eq(classMembers.classId, a.classId), eq(classMembers.role, "student"), eq(classMembers.status, "active")))).map((r) => [r.id, r.name]) : []);
  const seen = new Set<string>();
  const out: SubmissionRow[] = [];
  for (const d of draft) {
    if (d.studentId) {
      if (!roster.has(d.studentId)) throw invalid(`Not a student of this class: ${d.studentId}`);
      if (seen.has(d.studentId)) throw invalid("A student appears twice in the draft");
      seen.add(d.studentId);
    }
    const values = { status: "submitted" as const, source: "upload" as const, submittedAt: t, late: false, pages: d.pages, textMd: null, total: null, releasedAt: null };
    const [existing] = d.studentId ? await ctx.db.select().from(submissions).where(and(eq(submissions.assignmentId, a.id), eq(submissions.studentId, d.studentId))) : [];
    if (existing) {
      await ctx.db.delete(questionGrades).where(eq(questionGrades.submissionId, existing.id));
      const [row] = await ctx.db.update(submissions).set(values).where(eq(submissions.id, existing.id)).returning();
      out.push(row!);
    } else {
      const [row] = await ctx.db.insert(submissions).values({ assignmentId: a.id, studentId: d.studentId, studentName: d.studentId ? roster.get(d.studentId)! : d.studentName, createdAt: t, ...values }).returning();
      out.push(row!);
    }
  }
  return out;
}

/** Teacher edit of one question grade: recomputes the score with the rubric (contract §1.2). */
export async function patchGrade(ctx: Ctx, g: GradeRow, a: AssignmentRow, userId: string, b: z.infer<typeof GradePatch>) {
  const rubric = await rubricFor(ctx.db, a.id);
  const qItems = new Set(rubric.filter((r) => r.questionId === g.questionId).map((r) => r.id));
  const applied = b.appliedItems ?? g.appliedItems;
  for (const id of applied) if (!qItems.has(id)) throw invalid(`Rubric item ${id} is not on this question`);
  const adjustments = b.adjustments ?? g.adjustments;
  // Anchors (pins) only for applied items, one per item; un-applying an item drops its pin.
  const anchors = (b.anchors ?? g.itemAnchors ?? []).filter((x, i, all) => applied.includes(x.itemId) && all.findIndex((y) => y.itemId === x.itemId) === i);
  const score = scoreFor(g.max, rubric, g.questionId, applied, adjustments);
  const [row] = await ctx.db.update(questionGrades).set({
    appliedItems: applied, itemAnchors: anchors, adjustments, feedbackMd: b.feedbackMd ?? g.feedbackMd, status: b.status, score, gradedBy: userId, updatedAt: new Date(ctx.clock.now()),
  }).where(eq(questionGrades.id, g.id)).returning();
  await refreshSubmission(ctx.db, g.submissionId, (await assignmentQuestions(ctx.db, a)).length);
  return row!;
}

/**
 * Teacher grade for a question nobody has graded yet (no AI pass: Free plan, or the teacher is grading by hand). The grade
 * row is created on this first edit, so a submission is "graded" only once every question has one (`refreshSubmission`).
 * Like PATCH /question-grades/:id it edits whatever row exists (a "pending" one too: the AI pass failed on it).
 */
export async function handGrade(ctx: Ctx, s: SubmissionRow, a: AssignmentRow, questionId: string, userId: string, b: z.infer<typeof GradePatch>) {
  const q = (await assignmentQuestions(ctx.db, a)).find((x) => x.id === questionId);
  if (!q) throw notFound("Question not found");
  await ctx.db.insert(questionGrades).values({ submissionId: s.id, questionId: q.id, max: q.points, status: "pending", score: null }).onConflictDoNothing();
  const [g] = await ctx.db.select().from(questionGrades).where(and(eq(questionGrades.submissionId, s.id), eq(questionGrades.questionId, q.id)));
  return patchGrade(ctx, g!, a, userId, b);
}

/** Releases reviewed submissions (every grade approved/edited); updates mastery and notifies students. */
export async function releaseSubmissions(ctx: Ctx, a: AssignmentRow, ids: string[] | undefined) {
  const t = new Date(ctx.clock.now());
  const rows = await ctx.db.select().from(submissions).where(ids ? and(eq(submissions.assignmentId, a.id), inArray(submissions.id, ids)) : eq(submissions.assignmentId, a.id));
  const qs = await assignmentQuestions(ctx.db, a);
  const topic = new Map(qs.map((q) => [q.id, q.topic]));
  const released: string[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const s of rows) {
    if (s.status === "released") continue;
    if (s.status !== "reviewed") { skipped.push({ id: s.id, reason: s.status === "graded" ? "needs_review" : s.status }); continue; }
    await ctx.db.update(submissions).set({ status: "released", releasedAt: t }).where(eq(submissions.id, s.id));
    released.push(s.id);
    if (!s.studentId) continue;
    const grades = await ctx.db.select().from(questionGrades).where(eq(questionGrades.submissionId, s.id)).orderBy(asc(questionGrades.questionId));
    for (const g of grades) if (g.score !== null && g.max > 0) await updateMastery(ctx.db, s.studentId, topic.get(g.questionId), g.score / g.max, t, { classId: a.classId });
    await logEvent(ctx.db, { userId: s.studentId, kind: "release", at: t, classId: a.classId, payload: { assignmentId: a.id, submissionId: s.id, total: s.total, points: a.points } });
    const ev: EduEvent = { type: "released", assignmentId: a.id, submissionId: s.id };
    await ctx.events.event(s.studentId, "edu", ev);
  }
  return { released, skipped };
}

export async function teacherIds(ctx: Ctx, classId: string): Promise<string[]> {
  return (await ctx.db.select({ id: classMembers.userId }).from(classMembers)
    .where(and(eq(classMembers.classId, classId), inArray(classMembers.role, ["teacher", "ta"]), eq(classMembers.status, "active")))).map((r) => r.id);
}
