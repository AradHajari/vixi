// Teacher grading on the phone (contract §2.2): one submission × question at a time, grouped by question across
// the class (Gradescope style), rubric toggles with the shared score rule, and page pins for deductions.
// Pure, unit tested; the student feedback screen uses the same pins.
import { questionLabel, questionScore, type Adjustment, type AssignmentQuestion, type BatchSummary, type QuestionGrade, type RubricItem, type Submission } from "@hermes/protocol";

export interface QueueItem {
  submissionId: string; studentName: string; questionId: string; questionLabel: string;
  /** "" = nobody has graded this answer yet (no AI pass, e.g. the Free plan): the first hand grade creates it. */
  gradeId: string;
  status: QuestionGrade["status"];
}

/** Work a teacher can grade: handed in (pages or typed text) or already graded. */
const hasWork = (s: Submission) => s.status !== "missing" && ((s.grades?.length ?? 0) > 0 || s.pages.length > 0 || !!s.textMd);

/** A question nobody has graded yet: an empty grade (id "") that the first edit turns into a real one (`edu.gradeByHand`). */
export const blankGrade = (sub: Pick<Submission, "id">, q: Pick<AssignmentQuestion, "id" | "points">): QuestionGrade =>
  ({ id: "", submissionId: sub.id, questionId: q.id, score: null, max: q.points, status: "pending", appliedItems: [], adjustments: [], feedbackMd: "", aiConfidence: null, anchors: [] });

/** `grades` with this question's grade replaced (or added): a submission has one grade per question. */
export const withGrade = (grades: QuestionGrade[] | undefined, g: QuestionGrade): QuestionGrade[] => {
  const list = grades ?? [];
  return list.some((x) => x.questionId === g.questionId) ? list.map((x) => (x.questionId === g.questionId ? { ...x, ...g } : x)) : [...list, g];
};

/** Every gradable cell, question by question, students by name. Missing work and answers the AI pass is still on are left
 * out; work with no grade yet is a blank cell the teacher grades by hand. */
export function gradingQueue(questions: Pick<AssignmentQuestion, "id" | "label">[], subs: Submission[]): QueueItem[] {
  const rows = subs.filter(hasWork).sort((a, b) => a.studentName.localeCompare(b.studentName));
  const out: QueueItem[] = [];
  for (const q of questions) {
    for (const s of rows) {
      const g = s.grades?.find((x) => x.questionId === q.id);
      if (g?.status === "pending") continue;
      out.push({ submissionId: s.id, studentName: s.studentName, questionId: q.id, questionLabel: questionLabel(q.label), gradeId: g?.id ?? "", status: g?.status ?? "pending" });
    }
  }
  return out;
}

export const isApproved = (s: QuestionGrade["status"]) => s === "approved" || s === "edited";

/** The first item still waiting for review at or after `from` (wrapping), or -1 when everything is approved. */
export function nextToReview(queue: QueueItem[], from = 0): number {
  for (let k = 0; k < queue.length; k++) {
    const i = (from + k) % queue.length;
    if (!isApproved(queue[i]!.status)) return i;
  }
  return -1;
}

export function reviewedCount(queue: QueueItem[]): number {
  return queue.filter((q) => isApproved(q.status)).length;
}

/** Score with these rubric items applied (the control rule, so the number on screen matches after saving). */
export function scoreWith(max: number, items: RubricItem[], questionId: string, applied: string[], adjustments: Pick<Adjustment, "points">[]): number {
  const mine = items.filter((i) => i.questionId === questionId);
  return questionScore(max, mine, mine.filter((i) => applied.includes(i.id)), adjustments);
}

export function toggle(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Approve unchanged AI work, or mark it edited when the teacher changed the applied items. */
export function approvalStatus(original: readonly string[], now: readonly string[]): "approved" | "edited" {
  const a = [...original].sort().join(","), b = [...now].sort().join(",");
  return a === b ? "approved" : "edited";
}

export interface Pin {
  key: string;
  /** Box on the page, 0..1 of width/height. */
  box: [number, number, number, number];
  points: number;
  label: string;
  questionLabel: string;
}

/**
 * Pins drawn on page `page` (1-based): adjustments carry their own box; applied rubric items sit at the top-left of
 * their question's answer region (when the question has one on this page) and stack downwards.
 */
export function pinsForPage(page: number, questions: AssignmentQuestion[], grades: QuestionGrade[], rubric: RubricItem[]): Pin[] {
  const pins: Pin[] = [];
  for (const g of grades) {
    const q = questions.find((x) => x.id === g.questionId);
    const label = q ? questionLabel(q.label) : g.questionId;
    g.adjustments.forEach((a, i) => {
      if (a.box && (a.page ?? 1) === page) pins.push({ key: `${g.id}:a${i}`, box: a.box, points: a.points, label: a.reason, questionLabel: label });
    });
    const region = q?.region;
    if (!region || region.page !== page) continue;
    rubric.filter((it) => g.appliedItems.includes(it.id) && it.kind === "deduction").forEach((it, i) => {
      const [x, y, w] = region.box;
      pins.push({ key: `${g.id}:${it.id}`, box: [x + w * 0.62, y + 0.012 + i * 0.045, w * 0.36, 0.04], points: it.points, label: it.label, questionLabel: label });
    });
  }
  return pins;
}

/** "+1", "−2", "−0.5" */
export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");

/** Pages that show a question (assigned by the student), or all pages when none are assigned. */
export function pagesFor(sub: Pick<Submission, "pages">, questionId: string): number[] {
  const hit = sub.pages.map((p, i) => (p.questionIds.includes(questionId) ? i : -1)).filter((i) => i >= 0);
  return hit.length ? hit : sub.pages.map((_, i) => i);
}

/** What the chat results card of a personal grading batch (`tavix-batch:<id>`, GET /edu/assignments/:id/summary) says. */
export function batchView(s: Pick<BatchSummary, "assignment" | "rows" | "stats"> & Partial<Pick<BatchSummary, "aiGrading">>): { sub: string; status: string; reviewed: number; total: number; flagged: number } {
  const total = s.rows.length;
  const reviewed = s.rows.filter((r) => r.status === "reviewed" || r.status === "released" || r.status === "returned").length;
  const flagged = s.rows.filter((r) => r.flagged && r.status === "graded").length;
  const mean = s.stats.mean;
  const sub = [`${total} worksheet${total === 1 ? "" : "s"}`, mean !== null ? `Average ${Math.round(mean * 10) / 10}/${s.assignment.points}` : null].filter(Boolean).join(" · ");
  const waiting = total - reviewed;
  const status = !total ? "Nothing handed in yet."
    // Free plan: no grading job runs, so nothing is "still grading"; the teacher grades by hand (fix spec edu-agent-cards E3).
    : s.aiGrading === false && s.stats.graded < total && !s.rows.some((r) => r.status === "graded") && reviewed < total ? "Ready to grade by hand in Review."
    : s.stats.graded < total && !s.rows.some((r) => r.status === "graded") && reviewed < total ? "Vixi is still grading…"
    : !waiting ? "Every worksheet is reviewed."
    : `${waiting} of ${total} worksheet${total === 1 ? "" : "s"} waiting for your review${flagged ? ` · ${flagged} to check first` : ""}`;
  return { sub, status, reviewed, total, flagged };
}
