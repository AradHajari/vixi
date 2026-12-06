// Pure helpers for the learn screens (unit tested in lib.test.ts). No React here.
import type { CardState, PlanItem, Rating, StudySet, TutorMode } from "@hermes/protocol";
import { formatInterval, fsrsPreview, parseEduLink, type MaybeState } from "@hermes/client/edu";
import { studyHref } from "./overlay/target";

/** In-app href for a study object link (`tavix-deck:<id>` …): its overlay over chat (/app?study=…), or null. */
export function eduHref(ref: string | null | undefined): string | null {
  const l = ref ? parseEduLink(ref) : null;
  if (!l) return null;
  if (l.kind === "assignment" || l.kind === "batch") return `/app?grade=${encodeURIComponent(l.id)}`;
  return studyHref(`${l.kind}:${l.id}`);
}

/** Chat deep link used by "Turn into…" and "Ask Vixi" buttons (prefilled, not sent). */
export function chatHref(o: { q?: string; set?: string | null; mode?: TutorMode; classId?: string | null; assignment?: string | null }): string {
  const p = new URLSearchParams();
  if (o.q) p.set("q", o.q);
  if (o.set) p.set("set", o.set);
  if (o.mode) p.set("mode", o.mode);
  if (o.classId) p.set("class", o.classId);
  if (o.assignment) p.set("assignment", o.assignment);
  const s = p.toString();
  return s ? `/app?${s}` : "/app";
}

export type TurnInto = "notes" | "cards" | "quiz" | "test" | "plan" | "explain";
/** The prompt a "Turn into…" button puts in the composer. */
export function turnIntoPrompt(kind: TurnInto, set: Pick<StudySet, "title">, extra?: string): string {
  const t = `“${set.title}”`;
  switch (kind) {
    case "notes": return `Make study notes from my ${t} materials, with citations.`;
    case "cards": return `Make flashcards from my ${t} materials${extra ? `, focused on ${extra}` : ""}.`;
    case "quiz": return `Quiz me on ${t}${extra ? `, focused on ${extra}` : ""}: 10 questions, mixed types.`;
    case "test": return `Make a timed practice test on ${t}: 20 minutes, exam style.`;
    case "plan": return `Make me a study plan for ${t}. My exam is on `;
    case "explain": return `Explain the hardest idea in ${t} step by step.`;
  }
}

export const RATINGS: Array<{ rating: Rating; label: string; key: string }> = [
  { rating: 1, label: "Again", key: "1" }, { rating: 2, label: "Hard", key: "2" }, { rating: 3, label: "Good", key: "3" }, { rating: 4, label: "Easy", key: "4" },
];

/** The interval each rating button shows ("1m", "6m", "10m", "4d"), same FSRS + seed as the server. */
export function ratingIntervals(state: MaybeState, cardId: string, now = new Date()): Record<Rating, string> {
  // Cards that were never reviewed come back from /v1/edu/review/due with state null.
  const pv = fsrsPreview(state, now, { seed: cardId });
  return { 1: formatInterval(pv[1].intervalMs), 2: formatInterval(pv[2].intervalMs), 3: formatInterval(pv[3].intervalMs), 4: formatInterval(pv[4].intervalMs) };
}

/** A card's schedule state for the deck list; `interval` ("4d") is set when it is due later. Labels come from the caller's translator. */
export function dueState(state: MaybeState, now = Date.now()): { tone: "new" | "due" | "later"; interval: string } {
  if (!state || state.state === "new" && state.reps === 0) return { tone: "new", interval: "" };
  const ms = Date.parse(state.due) - now;
  if (ms <= 0) return { tone: "due", interval: "" };
  return { tone: "later", interval: formatInterval(ms) };
}

/** "New", "Due", "in 4d" for a card in the deck list. */
export function dueLabel(state: MaybeState, now = Date.now()): { text: string; tone: "new" | "due" | "later" } {
  const d = dueState(state, now);
  return { text: d.tone === "new" ? "New" : d.tone === "due" ? "Due" : `in ${d.interval}`, tone: d.tone };
}

/**
 * Review session queue: after a rating the card leaves the queue, unless it is due again within `relearnWindowMs`
 * (Again / learning steps), in which case it goes back at least `gap` cards later so it isn't shown twice in a row.
 */
export function requeue<T extends { card: { id: string } }>(queue: T[], current: T, nextDue: string | null, now = Date.now(), relearnWindowMs = 20 * 60_000, gap = 3): T[] {
  const rest = queue.filter((x) => x.card.id !== current.card.id);
  if (!nextDue || Date.parse(nextDue) - now > relearnWindowMs) return rest;
  const at = Math.min(rest.length, gap);
  return [...rest.slice(0, at), current, ...rest.slice(at)];
}

/** Plan items grouped by local day (unscheduled last), in time order. */
export function groupPlanByDay(items: PlanItem[]): Array<{ day: string | null; items: PlanItem[] }> {
  const key = (iso?: string) => {
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : null;
  };
  const sorted = [...items].sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
  const out: Array<{ day: string | null; items: PlanItem[] }> = [];
  for (const it of sorted) {
    const k = key(it.at);
    const last = out[out.length - 1];
    if (last && last.day === k) last.items.push(it);
    else out.push({ day: k, items: [it] });
  }
  return out;
}

/** Whole days from now until `iso` (negative when past). */
export function daysUntil(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const start = (x: number) => { const d = new Date(x); d.setHours(0, 0, 0, 0); return d.getTime(); };
  return Math.round((start(t) - start(now)) / 86_400_000);
}

/** "Exam today" / "Exam in 7 days" / "Exam was 2 days ago". */
export function examLabel(iso: string | null | undefined, now = Date.now()): string | null {
  const d = daysUntil(iso, now);
  if (d === null) return null;
  if (d === 0) return "Exam today";
  if (d === 1) return "Exam tomorrow";
  if (d > 1) return `Exam in ${d} days`;
  return `Exam was ${-d} day${d === -1 ? "" : "s"} ago`;
}

/** Plan item activity → tool key for its tile. */
export const ACTIVITY_TOOL = { notes: "notes", cards: "cards", quiz: "quiz", test: "test", tutor: "tutor" } as const;

/** "Good morning" / "Good afternoon" / "Good evening". */
export function greeting(d = new Date()): string {
  const h = d.getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** One calm status line for the learn home: "12 cards due · 3-day streak". */
export function statusLine(dueCards: number, streak: number): string {
  const parts = [dueCards ? `${dueCards} card${dueCards === 1 ? "" : "s"} due` : "No cards due", streak ? `${streak}-day streak` : "Start a streak today"];
  return parts.join(" · ");
}

/** A study set's emoji, or its first letter. */
export const setMark = (s: Pick<StudySet, "emoji" | "title">) => s.emoji || s.title.trim().slice(0, 1).toUpperCase() || "•";

/** Detects a YouTube link (source kind youtube vs url). */
export const isYouTube = (u: string) => /^(https?:\/\/)?(www\.|m\.)?(youtube\.com\/(watch|shorts|live)|youtu\.be\/)/i.test(u.trim());

/** Normalises a typed URL (adds https://) or returns null when it is not a URL. */
export function normalizeUrl(input: string): string | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname.includes(".")) return null;
    return u.toString();
  } catch { return null; }
}

/** iCalendar (.ics) for a plan's scheduled, unfinished sessions (download fallback for "Add to calendar"). */
export function planToIcs(plan: { id: string; title: string; items: PlanItem[] }, now = new Date()): string {
  const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vixi AI//Study plan//EN", "CALSCALE:GREGORIAN"];
  for (const it of plan.items) {
    if (!it.at || it.done) continue;
    const start = new Date(it.at);
    if (!Number.isFinite(start.getTime())) continue;
    const end = new Date(start.getTime() + it.minutes * 60_000);
    lines.push("BEGIN:VEVENT", `UID:${plan.id}-${it.id}@tavix.dev`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`,
      `SUMMARY:${esc(`Study: ${it.title}`)}`, `DESCRIPTION:${esc(`${plan.title} · ${it.minutes} min with Vixi AI`)}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
