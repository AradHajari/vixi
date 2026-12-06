// Pure quiz-player logic shared by the full-page player, timed tests and the inline chat quiz card (unit tested).
import type { QuizAnswerResult, QuizQuestion, QuizResponse } from "@hermes/protocol";
import { seededRandom } from "@hermes/client/edu";

export const KIND_LABEL: Record<QuizQuestion["kind"], string> = {
  mcq: "Multiple choice", multi: "Select all that apply", truefalse: "True or false", fill: "Fill in the blank",
  numeric: "Number", math: "Math", short: "Short answer", order: "Put in order",
};

/** Deterministic shuffle (same order on every render and device for a question). */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(seededRandom(`${seed}:${i}`) * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Starting response: order questions start shuffled (never already solved); the rest start empty. */
export function initialResponse(q: QuizQuestion): QuizResponse | undefined {
  if (q.kind !== "order" || !q.choices?.length) return undefined;
  const ids = q.choices.map((c) => c.id);
  let shuffled = seededShuffle(ids, q.id);
  if (shuffled.every((id, i) => id === ids[i]) && ids.length > 1) shuffled = [...ids.slice(1), ids[0]!];
  return shuffled;
}

/** Whether a response is complete enough to check. */
export function isAnswered(q: QuizQuestion, v: QuizResponse | undefined): boolean {
  if (v === undefined || v === null) return false;
  if (q.kind === "truefalse") return typeof v === "boolean" || v === "true" || v === "false";
  if (Array.isArray(v)) return q.kind === "order" ? v.length > 0 : v.length > 0;
  if (typeof v === "string") return v.trim().length > 0;
  return true;
}

/** Choice ids that are correct, from the key when the client has it, else from the server's readable `expected`. */
export function correctChoiceIds(q: QuizQuestion, result?: Pick<QuizAnswerResult, "expected"> | null): string[] {
  if (!q.choices?.length) return [];
  if (q.answer !== undefined) return (Array.isArray(q.answer) ? q.answer : [q.answer]).map(String);
  const exp = result?.expected;
  if (!exp) return [];
  const norm = (s: string) => s.trim().toLowerCase();
  if (q.kind === "mcq") return q.choices.filter((c) => norm(c.md) === norm(exp)).map((c) => c.id);
  const parts = exp.split(q.kind === "order" ? " → " : ", ").map(norm);
  if (q.kind === "order") return parts.map((p) => q.choices!.find((c) => norm(c.md) === p)?.id).filter((x): x is string => !!x);
  return q.choices.filter((c) => parts.includes(norm(c.md))).map((c) => c.id);
}

export type ChoiceState = "idle" | "selected" | "correct" | "wrong" | "missed";

/** How each choice looks: before checking (idle/selected) and after (correct pick, wrong pick, missed right answer). */
export function choiceStates(q: QuizQuestion, response: QuizResponse | undefined, result?: Pick<QuizAnswerResult, "correct" | "expected"> | null): Record<string, ChoiceState> {
  const picked = new Set((Array.isArray(response) ? response : response === undefined ? [] : [response]).map(String));
  const out: Record<string, ChoiceState> = {};
  const correct = result ? new Set(correctChoiceIds(q, result)) : null;
  for (const c of q.choices ?? []) {
    if (!result) { out[c.id] = picked.has(c.id) ? "selected" : "idle"; continue; }
    if (picked.has(c.id)) out[c.id] = correct?.has(c.id) || (result.correct && q.kind === "mcq") ? "correct" : "wrong";
    else out[c.id] = correct?.has(c.id) ? "missed" : "idle";
  }
  return out;
}

/** True/false as a boolean response (accepts "true"/"false" strings too). */
export function tfValue(v: QuizResponse | undefined): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === "true") return true;
  if (v === "false") return false;
  return null;
}

/** Topic rows for the results screen, worst first: Mastered ≥ 80 %, Needs work < 60 %, else Getting there. */
export function topicRows(byTopic: Record<string, { score: number; max: number }>): Array<{ topic: string; score: number; max: number; ratio: number; status: "mastered" | "close" | "needs" }> {
  return Object.entries(byTopic).map(([topic, t]) => {
    const ratio = t.max ? t.score / t.max : 0;
    return { topic, score: t.score, max: t.max, ratio, status: ratio >= 0.8 ? "mastered" as const : ratio < 0.6 ? "needs" as const : "close" as const };
  }).sort((a, b) => a.ratio - b.ratio || a.topic.localeCompare(b.topic));
}

/** Message key (under app.learn.quiz.verdict) for a score. */
export function verdictKey(ratio: number): "outstanding" | "strong" | "good" | "getting" | "rough" {
  if (ratio >= 0.95) return "outstanding";
  if (ratio >= 0.8) return "strong";
  if (ratio >= 0.6) return "good";
  if (ratio >= 0.4) return "getting";
  return "rough";
}

/** One short line for a score (English; the UI uses verdictKey). */
export function verdict(ratio: number): string {
  if (ratio >= 0.95) return "Outstanding work.";
  if (ratio >= 0.8) return "Strong result. A few to polish.";
  if (ratio >= 0.6) return "Good progress. Review the misses.";
  if (ratio >= 0.4) return "Getting there. Retry what you missed.";
  return "A rough one. Let's go over it together.";
}
