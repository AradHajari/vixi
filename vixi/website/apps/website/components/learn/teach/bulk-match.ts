// Bulk upload confirmation table (pure, unit tested): the server proposes a draft (name-box OCR or file name), the
// teacher fixes unmatched or wrong rows with roster dropdowns, and we only confirm a table without double matches.
import type { BulkDraftItem, ClassMember } from "@hermes/protocol";

export interface MatchRow { key: string; draft: BulkDraftItem; studentId: string | null; auto: boolean }
export type RosterEntry = Pick<ClassMember, "userId" | "name">;

export function initRows(draft: BulkDraftItem[]): MatchRow[] {
  return draft.map((d, i) => ({ key: `${i}:${d.pages[0]?.blob ?? i}`, draft: d, studentId: d.studentId, auto: !!d.studentId }));
}

/** Picks a student for a row; picking someone already used elsewhere moves them here (the other row becomes unmatched). */
export function assign(rows: MatchRow[], key: string, studentId: string | null): MatchRow[] {
  return rows.map((r) => {
    if (r.key === key) return { ...r, studentId, auto: false };
    if (studentId && r.studentId === studentId) return { ...r, studentId: null, auto: false };
    return r;
  });
}

/** Removes a row (a blank page, a duplicate scan). */
export const dropRow = (rows: MatchRow[], key: string) => rows.filter((r) => r.key !== key);

export function summary(rows: MatchRow[]) {
  const matched = rows.filter((r) => r.studentId).length;
  const ids = rows.map((r) => r.studentId).filter((x): x is string => !!x);
  const duplicates = ids.filter((x, i) => ids.indexOf(x) !== i);
  return { total: rows.length, matched, unmatched: rows.length - matched, duplicates: [...new Set(duplicates)], ready: rows.length > 0 && !duplicates.length };
}

/** Roster students not used by another row (for a row's dropdown; its own choice stays available). */
export function available(rows: MatchRow[], roster: RosterEntry[], key: string): RosterEntry[] {
  const used = new Set(rows.filter((r) => r.key !== key && r.studentId).map((r) => r.studentId));
  return roster.filter((m) => !used.has(m.userId));
}

/** The draft to POST to /bulk/confirm: matched rows carry the roster name; unmatched keep the scanned/file name. */
export function toDraft(rows: MatchRow[], roster: RosterEntry[]): BulkDraftItem[] {
  return rows.map((r) => {
    const m = r.studentId ? roster.find((x) => x.userId === r.studentId) : undefined;
    return { ...r.draft, studentId: m?.userId ?? null, studentName: m?.name ?? r.draft.studentName };
  });
}
