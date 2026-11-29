// Score rule and re-scoring (contract §1.2). Authoritative: question score = clamp(base + Σ applied + Σ adjustments).
import { type AssignmentQuestion, questionLabel, questionScore } from "@hermes/protocol";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db";
import { assignments, questionGrades, quizzes, rubricItems, submissions } from "../../db/schema";

export type AssignmentRow = typeof assignments.$inferSelect;
export type RubricRow = typeof rubricItems.$inferSelect;
export type GradeRow = typeof questionGrades.$inferSelect;
export type SubmissionRow = typeof submissions.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbLike = Db | Tx;

/** Questions to grade: the assignment's own, or (quiz assignments) the linked quiz's. */
export async function assignmentQuestions(db: DbLike, a: AssignmentRow): Promise<AssignmentQuestion[]> {
  if (a.questions.length || !a.quizId) return a.questions.map((q) => ({ ...q, label: questionLabel(q.label) }));
  const [q] = await db.select({ questions: quizzes.questions }).from(quizzes).where(eq(quizzes.id, a.quizId));
  return (q?.questions ?? []).map((x, i) => ({ id: x.id, label: String(i + 1), prompt_md: x.prompt_md, points: x.points ?? 1, expected_md: x.expected_md ?? (x.answer !== undefined ? String(x.answer) : undefined), topic: x.topic }));
}

export async function rubricFor(db: DbLike, assignmentId: string): Promise<RubricRow[]> {
  return db.select().from(rubricItems).where(eq(rubricItems.assignmentId, assignmentId)).orderBy(asc(rubricItems.questionId), asc(rubricItems.ord));
}

export function scoreFor(max: number, rubric: RubricRow[], questionId: string, applied: string[], adjustments: { points: number }[]): number {
  const items = rubric.filter((r) => r.questionId === questionId);
  const set = new Set(applied);
  return questionScore(max, items, items.filter((i) => set.has(i.id)), adjustments);
}

/** Σ question scores (null while nothing is graded) and the status that follows from the grades. */
export async function refreshSubmission(db: DbLike, submissionId: string, questionCount: number): Promise<void> {
  const [s] = await db.select().from(submissions).where(eq(submissions.id, submissionId));
  if (!s) return;
  const grades = await db.select().from(questionGrades).where(eq(questionGrades.submissionId, submissionId));
  const scored = grades.filter((g) => g.score !== null);
  const total = scored.length ? Math.round(scored.reduce((a, g) => a + g.score!, 0) * 100) / 100 : null;
  let status = s.status;
  const complete = grades.length >= questionCount && grades.every((g) => g.status !== "pending");
  if (!["released", "returned", "missing"].includes(s.status)) {
    if (complete && grades.every((g) => g.status === "approved" || g.status === "edited")) status = "reviewed";
    else if (complete) status = "graded";
  }
  await db.update(submissions).set({ total, status }).where(eq(submissions.id, submissionId));
}

/**
 * Re-scores every grade of `questionId` in `assignmentId` (a rubric item changed: its points, or its kind which
 * changes the base). One transaction, no model call. Returns the number of grades whose score changed.
 */
export async function rescoreQuestion(db: Db, assignmentId: string, questionId: string): Promise<number> {
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(assignments).where(eq(assignments.id, assignmentId));
    if (!a) return 0;
    const qs = await assignmentQuestions(tx, a);
    const rubric = await rubricFor(tx, assignmentId);
    const rows = await tx.select({ g: questionGrades }).from(questionGrades).innerJoin(submissions, eq(submissions.id, questionGrades.submissionId))
      .where(and(eq(submissions.assignmentId, assignmentId), eq(questionGrades.questionId, questionId), sql`${questionGrades.score} is not null`))
      .for("update");
    let affected = 0;
    const subs = new Set<string>();
    for (const { g } of rows) {
      const valid = g.appliedItems.filter((id) => rubric.some((r) => r.id === id));
      const score = scoreFor(g.max, rubric, questionId, valid, g.adjustments);
      if (score !== g.score || valid.length !== g.appliedItems.length) {
        await tx.update(questionGrades).set({ score, appliedItems: valid, itemAnchors: (g.itemAnchors ?? []).filter((x) => valid.includes(x.itemId)), updatedAt: new Date() }).where(eq(questionGrades.id, g.id));
        affected++;
        subs.add(g.submissionId);
      }
    }
    for (const id of subs) await refreshSubmission(tx, id, qs.length);
    return affected;
  });
}

export async function gradesFor(db: DbLike, submissionIds: string[]): Promise<GradeRow[]> {
  if (!submissionIds.length) return [];
  return db.select().from(questionGrades).where(inArray(questionGrades.submissionId, submissionIds));
}
