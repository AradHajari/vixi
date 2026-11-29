import { describe, expect, it } from "vitest";
import { DEFAULT_CLASS_POLICY, DEFAULT_SCHOOL_POLICY, type OrgCurrent } from "@hermes/protocol";
import { createTranslator } from "../../../lib/i18n/format";
import messages from "../../../../../../apps/app-assets/messages/app/en.json";
import { afterActor, auditLine, classPolicyChips, fmtHours, fmtMinutes, fmtRetention, isSchoolAdmin, niceTicks, normalizeDomain, policyPatch, schoolTab } from "./logic";

const t = createTranslator("en", messages, "app.learn.school");

describe("school console logic", () => {
  it("builds a minimal policy patch", () => {
    expect(policyPatch(DEFAULT_SCHOOL_POLICY, DEFAULT_SCHOOL_POLICY)).toBeNull();
    const draft = { ...DEFAULT_SCHOOL_POLICY, defaults: { ...DEFAULT_SCHOOL_POLICY.defaults, tutorMode: "socratic" as const }, locks: { ...DEFAULT_SCHOOL_POLICY.locks, tutorMode: true }, retentionDays: 180 };
    expect(policyPatch(DEFAULT_SCHOOL_POLICY, draft)).toEqual({ defaults: { tutorMode: "socratic" }, locks: { tutorMode: true }, retentionDays: 180 });
  });
  it("class chips show locks and non-defaults", () => {
    expect(classPolicyChips(DEFAULT_CLASS_POLICY, undefined, t)).toEqual([{ field: "tutorMode", label: "Tutor: Student’s choice", locked: false }]);
    const chips = classPolicyChips({ ...DEFAULT_CLASS_POLICY, tutorMode: "socratic", allowFinalAnswers: false }, { tutorMode: true }, t);
    expect(chips).toEqual([{ field: "tutorMode", label: "Tutor: Socratic", locked: true }, { field: "allowFinalAnswers", label: "No final answers", locked: false }]);
  });
  it("audit lines", () => {
    expect(auditLine({ id: "1", action: "edu.school.policy", actor: "u", actorName: "A", target: null, meta: { changed: ["defaults.tutorMode", "locks.tutorMode"] }, at: "" }, t))
      .toEqual({ title: "Changed school policy", detail: "Changed default tutor mode and tutor mode lock" });
    expect(auditLine({ id: "2", action: "edu.release", actor: "u", actorName: "A", target: null, meta: { summary: "Released grades on Lab" }, at: "" }, t).detail).toBe("Released grades on Lab");
  });
  it("audit details read after the actor", () => {
    expect(afterActor("Released grades on Lab")).toBe("released grades on Lab");
    expect(afterActor("Noah Kim joined Biology")).toBe("Noah Kim joined Biology");
  });
  it("formats and parses", () => {
    expect([fmtHours(null, t), fmtHours(0.5, t), fmtHours(26.4, t), fmtHours(72, t)]).toEqual(["–", "30 min", "26 h", "3 days"]);
    expect([fmtMinutes(45, t), fmtMinutes(120, t), fmtMinutes(135, t)]).toEqual(["45 min", "2 h", "2 h 15 min"]);
    expect([fmtRetention(365, t), fmtRetention(730, t), fmtRetention(180, t), fmtRetention(45, t)]).toEqual(["1 year", "2 years", "6 months", "45 days"]);
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(3)).toEqual([0, 1, 2, 3]);
    expect([normalizeDomain("https://Lakeview.edu/x"), normalizeDomain("me@school.org"), normalizeDomain("nope")]).toEqual(["lakeview.edu", "school.org", ""]);
    expect([schoolTab("policies"), schoolTab("bogus"), schoolTab(null)]).toEqual(["policies", "overview", "overview"]);
  });
  it("who is a school admin", () => {
    const cur = (kind: "school" | "company", permissions: string[]) => ({ org: { kind }, permissions }) as unknown as OrgCurrent;
    expect(isSchoolAdmin(cur("school", ["edu.school.admin"]))).toBe(true);
    expect(isSchoolAdmin(cur("school", ["edu.study"]))).toBe(false);
    expect(isSchoolAdmin(cur("company", ["edu.school.admin"]))).toBe(false);
    expect(isSchoolAdmin(null)).toBe(false);
  });
});
