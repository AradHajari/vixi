// Study overlays over chat (/app?study=<target>). Pure helpers, unit tested in target.test.ts. No React here.
//
//   review                 every due card
//   deck:<id>              review session for one deck ("Study now")
//   deck:<id>:cards        the deck's card list (edit, import, export)
//   quiz:<id>              quiz player (practice)
//   test:<id>              quiz player in timed-test mode
//   notes:<id>             notes reader
//   plan:<id>[:calendar]   study plan (or its "Add to calendar" step)
//   set:<id>[:<tab>]       study set overview (tab: notes, cards, quizzes, tests, plan, chat) or set:<id>:review
//
// /app?grade=<assignmentId> is reserved for the grading overlay (built separately).

export type StudyKind = "review" | "deck" | "quiz" | "test" | "notes" | "plan" | "set";
export interface StudyTarget { kind: StudyKind; id: string; sub: string | null }

const KINDS: readonly StudyKind[] = ["deck", "quiz", "test", "notes", "plan", "set"];
const ID = /^[\w-]{1,80}$/;
const SUB = /^[a-z]{1,20}$/;

export function parseStudy(v: string | null | undefined): StudyTarget | null {
  if (!v) return null;
  if (v === "review") return { kind: "review", id: "", sub: null };
  const [kind, id, sub, ...rest] = v.split(":");
  if (rest.length || !KINDS.includes(kind as StudyKind) || !id || !ID.test(id)) return null;
  if (sub !== undefined && !SUB.test(sub)) return null;
  return { kind: kind as StudyKind, id, sub: sub ?? null };
}

export function formatStudy(t: StudyTarget): string {
  return t.kind === "review" ? "review" : [t.kind, t.id, t.sub].filter(Boolean).join(":");
}

/** `/app?study=deck:abc` (the target's `:` stays readable). */
export function studyHref(target: string): string {
  return `/app?study=${target.replace(/[^\w:-]/g, encodeURIComponent)}`;
}

/** Old /app/learn/* deep links → the study target they now open (null: plain /app). */
export function legacyLearnTarget(segments: string[], q: URLSearchParams): string | null {
  const [kind, id, extra] = segments;
  const okId = !!id && ID.test(id);
  switch (kind) {
    case "review": {
      const deck = q.get("deck"); const set = q.get("set");
      if (deck && ID.test(deck)) return `deck:${deck}`;
      if (set && ID.test(set)) return `set:${set}:review`;
      return "review";
    }
    case "decks": return okId ? `deck:${id}` : null;
    case "quiz": return okId ? `${q.get("mode") === "test" ? "test" : "quiz"}:${id}` : null;
    case "notes": return okId ? `notes:${id}` : null;
    case "plans": return okId ? `plan:${id}${extra === "calendar" ? ":calendar" : ""}` : null;
    case "sets": {
      if (!okId) return null;
      const tab = q.get("tab");
      return `set:${id}${tab && SUB.test(tab) ? `:${tab}` : ""}`;
    }
    default: return null;
  }
}

/**
 * Same-chat href: `/app?…` links opened from a study overlay or a chat card keep the open chat (`s`), so closing
 * the overlay, or "Ask Vixi", lands back in that conversation. Other hrefs pass through.
 */
export function inChat(href: string, session: string | null): string {
  if (!session || !(href === "/app" || href.startsWith("/app?"))) return href;
  const [, query = ""] = href.split("?");
  if (/(^|&)s=/.test(query)) return href;
  return `/app?s=${encodeURIComponent(session)}${query ? `&${query}` : ""}`;
}
