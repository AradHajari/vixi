import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCHOOL_POLICY, EDU_PERMISSIONS, effectiveClassPolicy, hasPermission, initialClassPolicy, lockedViolations, mergeSchoolPolicy,
  schoolPolicyFrom,
} from "./index.ts";

describe("school policy", () => {
  const school = mergeSchoolPolicy(DEFAULT_SCHOOL_POLICY, { defaults: { tutorMode: "explain", allowFinalAnswers: false }, locks: { tutorMode: true, allowFinalAnswers: true } });

  it("reads orgs.settings.edu with defaults, and merges patches deeply", () => {
    expect(schoolPolicyFrom({})).toEqual(DEFAULT_SCHOOL_POLICY);
    expect(schoolPolicyFrom({ edu: { retentionDays: 5 } })).toEqual(DEFAULT_SCHOOL_POLICY); // invalid → defaults
    expect(DEFAULT_SCHOOL_POLICY).toMatchObject({ contentFilter: true, guardiansEnabled: false, retentionDays: 365, locks: { tutorMode: false } });
    expect(mergeSchoolPolicy(school, { lms: { classroomDomain: "lakeview.edu" } }).lms).toMatchObject({ classroomDomain: "lakeview.edu", passback: false });
    expect(school.locks).toEqual({ tutorMode: true, allowFinalAnswers: true, transcriptsVisible: false });
  });

  it("new classes start from the school defaults; locked fields can only get stricter", () => {
    expect(initialClassPolicy(school)).toMatchObject({ tutorMode: "explain", allowFinalAnswers: false });
    expect(initialClassPolicy(school, { tutorMode: "socratic" }).tutorMode).toBe("socratic"); // stricter is fine
    expect(initialClassPolicy(school, { tutorMode: "cram" }).tutorMode).toBe("explain"); // looser is clamped
    const v = effectiveClassPolicy(school, { tutorMode: "student_choice", allowFinalAnswers: true, transcriptsVisible: false, aiGradingRequiresApproval: true });
    expect(v.policy).toMatchObject({ tutorMode: "explain", allowFinalAnswers: false });
    expect(v.locks).toEqual({ tutorMode: true, allowFinalAnswers: true });
    expect(effectiveClassPolicy(null, { tutorMode: "cram" }).locks).toEqual({});
    expect(lockedViolations(school, { tutorMode: "cram", transcriptsVisible: false })).toEqual(["tutorMode"]);
    expect(lockedViolations(school, { tutorMode: "socratic", allowFinalAnswers: false })).toEqual([]);
    expect(lockedViolations(null, { tutorMode: "cram" })).toEqual([]);
  });

  it("edu permissions are merged into the enterprise roles", () => {
    expect(hasPermission("teacher", "edu.class.create")).toBe(true);
    expect(hasPermission("student", "edu.class.create")).toBe(false);
    expect(hasPermission("student", "edu.submit")).toBe(true);
    expect(hasPermission("guardian", "edu.guardian.view")).toBe(true);
    for (const p of EDU_PERMISSIONS) {
      expect(hasPermission("school_admin", p)).toBe(true);
      expect(hasPermission("owner", p)).toBe(true);
      expect(hasPermission("admin", p)).toBe(true);
    }
    expect(hasPermission("member", "edu.school.admin")).toBe(false);
  });
});
