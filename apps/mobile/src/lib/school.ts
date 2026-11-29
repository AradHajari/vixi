// School overview helpers (GET /v1/edu/school; docs/education/CONTRACT.md §2.6). Pure, so vitest covers them.
import type { OrgCurrent, SchoolOverview, SchoolPolicy } from "@hermes/protocol";

const ADMIN_ROLES = ["owner", "admin", "school_admin"];

/** The School row shows only for an admin of a school org. */
export function isSchoolAdmin(cur: Pick<OrgCurrent, "org" | "membership"> | null | undefined): boolean {
  return !!cur && cur.org?.kind === "school" && ADMIN_ROLES.includes(String(cur.membership?.role));
}

export function schoolErrorText(e: unknown): string {
  const status = (e as { status?: number } | null)?.status;
  if (status === 403) return "School tools need a school admin account.";
  if (status === 404) return "You're not part of a school yet.";
  return e instanceof Error && e.message ? e.message : "Couldn't load your school. Pull to try again.";
}

const TUTOR_MODE_LABEL: Record<SchoolPolicy["defaults"]["tutorMode"], string> = {
  student_choice: "Student's choice", explain: "Explain", socratic: "Socratic", cram: "Cram",
};

export interface PolicyRow { key: string; label: string; value: string; locked: boolean }

/** The school policies as read-only rows (a locked default applies to every class). */
export function policyRows(p: SchoolPolicy): PolicyRow[] {
  const yes = (b: boolean) => (b ? "On" : "Off");
  return [
    { key: "tutorMode", label: "Default tutor mode", value: TUTOR_MODE_LABEL[p.defaults.tutorMode] ?? p.defaults.tutorMode, locked: !!p.locks.tutorMode },
    { key: "allowFinalAnswers", label: "Allow final answers", value: p.defaults.allowFinalAnswers ? "Allowed" : "Not allowed", locked: !!p.locks.allowFinalAnswers },
    { key: "transcriptsVisible", label: "Transcripts visible to teachers", value: yes(p.defaults.transcriptsVisible), locked: !!p.locks.transcriptsVisible },
    { key: "contentFilter", label: "Content filter", value: yes(p.contentFilter), locked: false },
    { key: "retentionDays", label: "Keep student activity", value: `${p.retentionDays} days`, locked: false },
    { key: "guardiansEnabled", label: "Guardian summaries", value: yes(p.guardiansEnabled), locked: false },
  ];
}

export function countTiles(o: SchoolOverview): { key: string; label: string; value: string }[] {
  const n = (v: number) => (Number.isFinite(v) ? v.toLocaleString("en-US") : "—");
  const mins = o.usage.studyMinutes;
  return [
    { key: "classes", label: "Classes", value: n(o.counts.classes) },
    { key: "teachers", label: "Teachers", value: n(o.counts.teachers) },
    { key: "students", label: "Students", value: n(o.counts.students) },
    { key: "guardians", label: "Guardians", value: n(o.counts.guardians) },
    { key: "weeklyActive", label: "Active this week", value: n(o.usage.weeklyActive) },
    { key: "studyMinutes", label: "Study time (7 days)", value: mins >= 120 ? `${n(Math.round(mins / 60))} h` : `${n(mins)} min` },
  ];
}
