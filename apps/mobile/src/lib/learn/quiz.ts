// Quiz / test player logic (contract §2.1 attempts). The server grades; this module decides when an answer can be
// sent, how order questions start out, and how results read. Pure, unit tested.
import type { QuizQuestion, QuizResponse } from "@hermes/protocol";

export const KIND_LABEL: Record<QuizQuestion["kind"], string> = {
  mcq: "Multiple choice", multi: "Select all that apply", truefalse: "True or false", fill: "Fill in the blank",
  numeric: "Number", math: "Expression", short: "Short answer", order: "Put in order",
};

export const letter = (i: number) => String.fromCharCode(65 + i);

/** The response a question starts with (order questions start shuffled, everything else empty). */
export function initialResponse(q: QuizQuestion): QuizResponse | null {
  if (q.kind === "order") return shuffledIds(q).slice();
  if (q.kind === "multi") return [];
  return null;
}

/** Order choices in a deterministic order that is never the given one (the server keeps the answer order). */
export function shuffledIds(q: Pick<QuizQuestion, "id" | "choices">): string[] {
  const ids = (q.choices ?? []).map((c) => c.id);
  if (ids.length < 2) return ids;
  let h = 2166136261;
  for (const ch of q.id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const out = ids.slice();
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  if (out.every((x, i) => x === ids[i])) out.push(out.shift()!);
  return out;
}

/** Whether the response is complete enough to check. */
export function canSubmit(q: QuizQuestion, r: QuizResponse | null): boolean {
  if (r === null || r === undefined) return false;
  switch (q.kind) {
    case "mcq": return typeof r === "string" && r.length > 0;
    case "multi": return Array.isArray(r) && r.length > 0;
    case "truefalse": return typeof r === "boolean";
    case "order": return Array.isArray(r) && r.length === (q.choices?.length ?? 0);
    case "numeric": return typeof r === "number" ? Number.isFinite(r) : typeof r === "string" && /[0-9]/.test(r);
    default: return typeof r === "string" && r.trim().length > 0;
  }
}

/** What the API gets: numeric text stays text when it carries a unit ("9.8 m/s^2"), else a number. */
export function toWire(q: QuizQuestion, r: QuizResponse): QuizResponse {
  if (q.kind === "numeric" && typeof r === "string") {
    const t = r.trim().replace(/,/g, "");
    return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : r.trim();
  }
  return typeof r === "string" ? r.trim() : r;
}

export function toggleMulti(r: QuizResponse | null, id: string): string[] {
  const cur = Array.isArray(r) ? r : [];
  return cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
}

export function move<T>(list: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list.slice();
  const out = list.slice();
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x!);
  return out;
}

/** "04:59", "1:02:03". Negative clamps to 0. */
export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const mm = String(m).padStart(2, "0"), ss = String(r).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Seconds left on a timed test (null when untimed). */
export function secondsLeft(startedAt: string, limitSec: number | null, now: number): number | null {
  if (!limitSec) return null;
  return Math.max(0, Math.round(limitSec - (now - Date.parse(startedAt)) / 1000));
}

export type TopicStatus = "mastered" | "needs_work" | "getting_there";
export interface TopicRow { topic: string; score: number; max: number; pct: number; status: TopicStatus }

export function topicRows(byTopic: Record<string, { score: number; max: number }>): TopicRow[] {
  return Object.entries(byTopic).map(([topic, t]) => {
    const pct = t.max ? t.score / t.max : 0;
    return { topic, score: t.score, max: t.max, pct, status: (pct >= 0.85 ? "mastered" : pct < 0.6 ? "needs_work" : "getting_there") as TopicStatus };
  }).sort((a, b) => a.pct - b.pct || a.topic.localeCompare(b.topic));
}

export const TOPIC_LABEL: Record<TopicStatus, string> = { mastered: "Mastered", needs_work: "Needs work", getting_there: "Getting there" };

/** One calm sentence for the results screen. */
export function headline(pct: number): string {
  if (pct >= 0.9) return "Outstanding work.";
  if (pct >= 0.75) return "Great work.";
  if (pct >= 0.5) return "Good progress. Review what you missed.";
  return "A good start. Let's go over the misses.";
}

/** Points for display: 1, 1.5, 0.25. */
export const pts = (n: number) => String(Math.round(n * 100) / 100);
