// Pure helpers for personal grading batches (contract §2.9): the chat results card and the grading overlay.
import type { Assignment, BatchPassbackResult, BatchSummary, Submission } from "@hermes/protocol";
import { createTranslator, type Translator } from "../../../lib/i18n/format";
import { fmtScore } from "./grading-model";

const PROVIDER = { classroom: "Google Classroom", canvas: "Canvas" } as const;
export const providerName = (p: keyof typeof PROVIDER) => PROVIDER[p];

/** English fallback for callers that do not pass a translator yet (same text as app.learn.teach.batch). */
const FALLBACK = createTranslator("en", {
  stats: { graded: "{graded} of {total} graded", mean: "mean {value}", median: "median {value}" },
  feedback: { notGraded: "Total: not graded yet", total: "Total: {score} / {max}", question: "Question {label}: {score} / {max}" },
});

/** "3 graded of 3 · mean 7.5 · median 8" (graded first, the averages once there are any). `t` is scoped to app.learn.teach.batch. */
export function statsLine(s: BatchSummary, t: Translator = FALLBACK): string {
  const { graded, total, mean, median } = s.stats;
  return [t("stats.graded", { graded, total }), mean !== null ? t("stats.mean", { value: fmtScore(mean) }) : null, median !== null ? t("stats.median", { value: fmtScore(median) }) : null].filter(Boolean).join(" · ");
}

/** A safe download name: "Linear Equations Worksheet grades.csv". */
export function exportName(title: string, suffix: string): string {
  return `${(title || "grades").replace(/[^\w .-]+/g, "_").trim().slice(0, 80) || "grades"} ${suffix}`;
}

/** Per-student feedback as plain text, to paste into an email or an LMS comment. `t` is scoped to app.learn.teach.batch. */
export function feedbackText(a: Pick<Assignment, "title" | "points" | "questions">, s: Pick<Submission, "studentName" | "total" | "grades">, t: Translator = FALLBACK): string {
  const lines = [`${a.title}: ${s.studentName}`, s.total === null ? t("feedback.notGraded") : t("feedback.total", { score: fmtScore(s.total), max: fmtScore(a.points) })];
  for (const q of a.questions) {
    const g = s.grades?.find((x) => x.questionId === q.id);
    const score = g?.score === null || g?.score === undefined ? "–" : fmtScore(g.score);
    lines.push(`${t("feedback.question", { label: q.label, score, max: fmtScore(q.points) })}${g?.feedbackMd?.trim() ? `. ${g.feedbackMd.trim()}` : ""}`);
  }
  return lines.join("\n");
}

const ERR_KEYS = new Set(["not_reviewed", "no_lms_submission", "passback_not_allowed", "not_found"]);
/** "Sent 3 grades to Google Classroom · 1 not approved yet". `t` is scoped to app.learn.teach.batch. */
export function passbackLine(r: BatchPassbackResult, provider: keyof typeof PROVIDER, t: Translator): string {
  const byErr = new Map<string, number>();
  for (const f of r.failed) byErr.set(f.error, (byErr.get(f.error) ?? 0) + 1);
  const sent = r.sent ? t("passback.sent", { count: r.sent, provider: PROVIDER[provider] }) : t("passback.none", { provider: PROVIDER[provider] });
  return [sent, ...[...byErr].map(([e, n]) => t("passback.failure", { count: n, reason: ERR_KEYS.has(e) ? t(`passback.err.${e}`) : e }))].join(" · ");
}
