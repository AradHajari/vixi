// Pure grading logic for the review UI (unit tested): optimistic scoring with the shared score rule, the keyboard
// map, grid progress and release selection. The server stays authoritative; these mirror it for instant feedback.
import { questionScore, type Adjustment, type AssignmentQuestion, type QuestionGrade, type RubricItem, type Submission } from "@hermes/protocol";

export type GradeLike = Pick<QuestionGrade, "questionId" | "max" | "appliedItems" | "adjustments" | "status" | "score"> & { anchors?: QuestionGrade["anchors"] };

/** Score of one grade under the current rubric (contract §1.2). */
export function scoreFor(g: Pick<GradeLike, "questionId" | "max" | "appliedItems" | "adjustments">, rubric: Pick<RubricItem, "id" | "questionId" | "points" | "kind">[]): number {
  const items = rubric.filter((i) => i.questionId === g.questionId);
  return questionScore(g.max, items, items.filter((i) => g.appliedItems.includes(i.id)), g.adjustments);
}

/** Toggles a rubric item on a grade: re-scores, drops the item's pin when it is removed, marks it edited. */
export function toggleItem<G extends GradeLike>(g: G, itemId: string, rubric: Pick<RubricItem, "id" | "questionId" | "points" | "kind">[]): G {
  const on = g.appliedItems.includes(itemId);
  const appliedItems = on ? g.appliedItems.filter((x) => x !== itemId) : [...g.appliedItems, itemId];
  const next = { ...g, appliedItems, status: "edited" as const, anchors: (g.anchors ?? []).filter((a) => appliedItems.includes(a.itemId)) };
  return { ...next, score: scoreFor(next, rubric) };
}

export function withAdjustments<G extends GradeLike>(g: G, adjustments: Adjustment[], rubric: Pick<RubricItem, "id" | "questionId" | "points" | "kind">[]): G {
  const next = { ...g, adjustments, status: "edited" as const };
  return { ...next, score: scoreFor(next, rubric) };
}

/** Re-scores every graded cell after a rubric edit (what PATCH /rubric-items/:id does server-side). Returns the count of grades using the item. */
export function rescoreSubmissions(subs: Submission[], rubric: RubricItem[], changedItemId?: string): { subs: Submission[]; affected: number } {
  let affected = 0;
  const out = subs.map((s) => {
    if (!s.grades?.length) return s;
    if (changedItemId && s.grades.some((g) => g.appliedItems.includes(changedItemId))) affected++;
    const grades = s.grades.map((g) => (g.status === "pending" ? g : { ...g, score: scoreFor(g, rubric) }));
    const total = grades.every((g) => g.score !== null) ? Math.round(grades.reduce((t, g) => t + (g.score ?? 0), 0) * 100) / 100 : null;
    return { ...s, grades, total };
  });
  return { subs: out, affected };
}

// ── keyboard (Gradescope-style) ──────────────────────────────────────────────
export type KeyAction =
  | { t: "toggle"; itemId: string }
  | { t: "approve" }
  | { t: "move"; to: number }
  | { t: "regrade" }
  | { t: "question"; delta: 1 | -1 }
  | { t: "help" };
export interface KeyInput { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; inField?: boolean }
export interface KeyContext { itemIds: string[]; index: number; count: number }

/** 1–9 toggle rubric items, A approve, J/K next/previous student, R regrade with AI, [ ] previous/next question, ? help. */
export function keyAction(e: KeyInput, ctx: KeyContext): KeyAction | null {
  if (e.inField || e.metaKey || e.ctrlKey || e.altKey) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (/^[1-9]$/.test(k)) {
    const id = ctx.itemIds[Number(k) - 1];
    return id ? { t: "toggle", itemId: id } : null;
  }
  if (k === "a") return { t: "approve" };
  if (k === "r") return { t: "regrade" };
  if (k === "j" || k === "ArrowDown") return ctx.index < ctx.count - 1 ? { t: "move", to: ctx.index + 1 } : null;
  if (k === "k" || k === "ArrowUp") return ctx.index > 0 ? { t: "move", to: ctx.index - 1 } : null;
  if (k === "]") return { t: "question", delta: 1 };
  if (k === "[") return { t: "question", delta: -1 };
  if (k === "?") return { t: "help" };
  return null;
}

// ── grid ─────────────────────────────────────────────────────────────────────
export type CellTone = "empty" | "pending" | "ai" | "reviewed";
export function cellTone(g: Pick<QuestionGrade, "status"> | undefined): CellTone {
  if (!g) return "empty";
  if (g.status === "pending") return "pending";
  if (g.status === "ai") return "ai";
  return "reviewed";
}

/** Students that can be graded: they handed something in (pages or typed text), or already have grades. With no AI pass
 * (Free plan) their questions have no grade yet and the teacher grades them by hand. */
export const gradable = (subs: Submission[]) => subs.filter((s) => s.status !== "missing" && ((s.grades?.length ?? 0) > 0 || s.pages.length > 0 || !!s.textMd));

/** A question nobody has graded yet: an empty grade (id "") that the first edit turns into a real one (`edu.gradeByHand`). */
export const blankGrade = (sub: Pick<Submission, "id">, q: Pick<AssignmentQuestion, "id" | "points">): QuestionGrade =>
  ({ id: "", submissionId: sub.id, questionId: q.id, score: null, max: q.points, status: "pending", appliedItems: [], adjustments: [], feedbackMd: "", aiConfidence: null, anchors: [] });

/** `grade` with the question's grade replaced (or added): a submission has one grade per question. */
export const withGrade = (grades: QuestionGrade[] | undefined, g: QuestionGrade): QuestionGrade[] => {
  const list = grades ?? [];
  return list.some((x) => x.questionId === g.questionId) ? list.map((x) => (x.questionId === g.questionId ? g : x)) : [...list, g];
};

export interface QuestionProgress { questionId: string; total: number; pending: number; ai: number; reviewed: number; mean: number | null }
export function questionProgress(subs: Submission[], questions: Pick<AssignmentQuestion, "id">[]): QuestionProgress[] {
  const rows = gradable(subs);
  return questions.map((q) => {
    const gs = rows.map((s) => s.grades?.find((g) => g.questionId === q.id)).filter((g): g is QuestionGrade => !!g);
    const scored = gs.filter((g) => g.score !== null);
    return {
      questionId: q.id, total: rows.length,
      pending: gs.filter((g) => g.status === "pending").length,
      ai: gs.filter((g) => g.status === "ai").length,
      reviewed: gs.filter((g) => g.status === "approved" || g.status === "edited").length,
      mean: scored.length ? Math.round((scored.reduce((t, g) => t + g.score!, 0) / scored.length) * 100) / 100 : null,
    };
  });
}

/** Index of the next student (after `from`, wrapping) whose grade on this question still needs review, or -1. */
export function nextToReview(rows: Submission[], questionId: string, from: number): number {
  for (let k = 1; k <= rows.length; k++) {
    const i = (from + k) % rows.length;
    const g = rows[i]!.grades?.find((x) => x.questionId === questionId);
    if (!g || g.status === "ai" || g.status === "pending") return i;
  }
  return -1;
}

/** What "Release" would send: all fully reviewed work, or the selected rows that are graded or reviewed. */
export function releasable(subs: Submission[], selected: Set<string> | null): Submission[] {
  if (selected?.size) return subs.filter((s) => selected.has(s.id) && (s.status === "reviewed" || s.status === "graded"));
  return subs.filter((s) => s.status === "reviewed");
}

export const fmtScore = (n: number | null | undefined) => (n === null || n === undefined ? "–" : Number.isInteger(n) ? String(n) : n.toFixed(n * 10 === Math.round(n * 10) ? 1 : 2));
export const fmtPoints = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${fmtScore(Math.abs(n))}`;
