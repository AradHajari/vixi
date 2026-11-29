// Pure helpers for the school admin console (Settings → School, /app/settings/school): policy form ↔ patch, audit wording, number formats.
import type { Translator } from "../../../lib/i18n/format";
import type { ClassPolicy, OrgCurrent, PolicyLocks, SchoolAuditEntry, SchoolPolicy, SchoolPolicyField, SchoolPolicyPatch } from "@hermes/protocol";

export const SCHOOL_TABS = ["overview", "classes", "teachers", "students", "policies", "lms", "data"] as const;
export type SchoolTab = (typeof SCHOOL_TABS)[number];
export const schoolTab = (v: string | null): SchoolTab => ((SCHOOL_TABS as readonly string[]).includes(v ?? "") ? (v as SchoolTab) : "overview");

/** Can this org membership open the console? (school org + edu.school.admin: owner, admin or school_admin). */
export const isSchoolAdmin = (cur: OrgCurrent | null | undefined) => !!cur && cur.org.kind === "school" && cur.permissions.includes("edu.school.admin");

/** `t` in the logic helpers below is the translator scoped to app.learn.school. */
export const tutorModeLabel = (t: Translator, mode: ClassPolicy["tutorMode"]): string => t(`tutorMode.${mode}`);

/** Short chip text for one class policy field. */
export function policyChip(field: SchoolPolicyField, p: ClassPolicy, t: Translator): string {
  if (field === "tutorMode") return t("chip.tutor", { mode: tutorModeLabel(t, p.tutorMode) });
  if (field === "allowFinalAnswers") return p.allowFinalAnswers ? t("chip.finalAnswersOn") : t("chip.noFinalAnswers");
  return p.transcriptsVisible ? t("chip.transcriptsVisible") : t("chip.transcriptsPrivate");
}
/** Chips shown on a class page: always tutor mode; the others only when locked or not the default. */
export function classPolicyChips(p: ClassPolicy, locks: PolicyLocks = {}, t: Translator): Array<{ field: SchoolPolicyField; label: string; locked: boolean }> {
  const out: Array<{ field: SchoolPolicyField; label: string; locked: boolean }> = [{ field: "tutorMode", label: policyChip("tutorMode", p, t), locked: !!locks.tutorMode }];
  if (locks.allowFinalAnswers || !p.allowFinalAnswers) out.push({ field: "allowFinalAnswers", label: policyChip("allowFinalAnswers", p, t), locked: !!locks.allowFinalAnswers });
  if (locks.transcriptsVisible || p.transcriptsVisible) out.push({ field: "transcriptsVisible", label: policyChip("transcriptsVisible", p, t), locked: !!locks.transcriptsVisible });
  return out;
}

/** Minimal PATCH body that turns `cur` into `draft` (nested objects only carry their changed keys); null = no change. */
export function policyPatch(cur: SchoolPolicy, draft: SchoolPolicy): SchoolPolicyPatch | null {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(draft) as Array<keyof SchoolPolicy>) {
    const a = cur[k], b = draft[k];
    if (b && typeof b === "object") {
      const diff: Record<string, unknown> = {};
      for (const [kk, v] of Object.entries(b)) if ((a as Record<string, unknown>)[kk] !== v) diff[kk] = v;
      if (Object.keys(diff).length) out[k] = diff;
    } else if (a !== b) out[k] = b;
  }
  return Object.keys(out).length ? (out as SchoolPolicyPatch) : null;
}

const ACTION_KEY: Record<string, string> = {
  "edu.school.policy": "policy", "edu.release": "release", "edu.roster.add": "rosterAdd", "edu.roster.remove": "rosterRemove",
  "edu.school.guardian.invite": "guardianInvite", "edu.school.guardian.resend": "guardianResend", "edu.school.guardian.remove": "guardianRemove",
  "edu.school.student.under13": "under13", "member.update": "roleChanged", "member.invite": "invited", "member.join": "joined",
  "member.offboard": "removed", "org.create": "created",
};
const PATH_KEY: Record<string, string> = {
  "defaults.tutorMode": "defaultTutorMode", "defaults.allowFinalAnswers": "finalAnswers", "defaults.transcriptsVisible": "transcripts",
  "locks.tutorMode": "tutorModeLock", "locks.allowFinalAnswers": "finalAnswersLock", "locks.transcriptsVisible": "transcriptsLock",
  contentFilter: "contentFilter", retentionDays: "retention", guardiansEnabled: "guardianSummaries",
  "lms.provider": "defaultLms", "lms.classroomDomain": "classroomDomain", "lms.canvasHost": "canvasHost", "lms.canvasClientId": "canvasKey", "lms.passback": "gradePassback",
};
/** One line for the audit trail: what kind of change (title) and what happened (detail: changed fields or the summary). */
export function auditLine(e: SchoolAuditEntry, t: Translator): { title: string; detail: string } {
  const ak = ACTION_KEY[e.action];
  const title = ak ? t(`audit.action.${ak}`) : e.action.replace(/^edu\./, "").replace(/[._]/g, " ");
  const changed = Array.isArray(e.meta.changed) ? (e.meta.changed as string[]).map((p) => (PATH_KEY[p] ? t(`audit.path.${PATH_KEY[p]}`) : p)) : null;
  const detail = e.action === "edu.school.policy" && changed?.length ? t("audit.changed", { list: listOf(changed, t.locale) }) : typeof e.meta.summary === "string" ? e.meta.summary : "";
  return { title, detail };
}
/** "Released grades on Lab" → "released grades on Lab", so it reads after the actor's name (English only; names stay capitalised). */
export const afterActor = (s: string, locale = "en") => (locale === "en" && /^(Changed|Released|Added|Removed|Invited|Resent|Marked|Unmarked|Created|Saved)\b/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const listOf = (xs: string[], locale: string) => (xs.length <= 1 ? xs.join("") : new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(xs));

export function fmtHours(h: number | null, t: Translator): string {
  if (h === null) return "–";
  if (h < 1) return t("fmt.min", { count: Math.max(1, Math.round(h * 60)) });
  if (h < 48) return t("fmt.hours", { count: Math.round(h) });
  return t("fmt.days", { count: Math.round(h / 24) });
}
export function fmtMinutes(m: number, t: Translator): string {
  if (m < 60) return t("fmt.min", { count: m });
  const h = Math.floor(m / 60), r = m % 60;
  return r ? t("fmt.hoursMin", { hours: h, minutes: r }) : t("fmt.hours", { count: h });
}
export function fmtRetention(days: number, t: Translator): string {
  if (days % 365 === 0) return t("fmt.years", { count: days / 365 });
  if (days % 30 === 0) return t("fmt.months", { count: days / 30 });
  return t("fmt.days", { count: days });
}
export const RETENTION_OPTIONS = [90, 180, 365, 730, 1095, 2555];

/** Edu event kinds → learn tool keys (colour + glyph); the label is app.learn.school.toolEvent.<kind>. */
export const TOOL_OF_EVENT: Record<string, { tool: "cards" | "tutor" | "quiz" | "test" | "notes" | "plan" | "grade" | "capture" }> = {
  cards: { tool: "cards" }, tutor: { tool: "tutor" }, quiz: { tool: "quiz" },
  test: { tool: "test" }, notes: { tool: "notes" }, plan: { tool: "plan" },
  grade: { tool: "grade" }, capture: { tool: "capture" },
};

/** Nice y-axis max and ticks for a small count chart. */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : Math.pow(10, Math.floor(Math.log10(max))) * (max / Math.pow(10, Math.floor(Math.log10(max))) <= 2 ? 0.5 : 1);
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => Math.round(i * step * 100) / 100);
}
export const weekday = (day: string, locale?: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, { weekday: "short", timeZone: "UTC" });

/** "lakeview.edu" from free text (accepts a URL or an email); "" when it isn't a domain. */
export function normalizeDomain(v: string): string {
  const d = v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^.*@/, "").replace(/\/.*$/, "");
  return /^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(d) ? d : "";
}
