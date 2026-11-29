import { DEFAULT_SCHOOL_POLICY, type SchoolOverview } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { countTiles, isSchoolAdmin, policyRows, schoolErrorText } from "./school";

const org = (kind: "school" | "company", role: string) =>
  ({ org: { kind }, membership: { role } }) as unknown as Parameters<typeof isSchoolAdmin>[0];

describe("school overview", () => {
  it("shows the School row only to school admins", () => {
    expect(isSchoolAdmin(org("school", "school_admin"))).toBe(true);
    expect(isSchoolAdmin(org("school", "owner"))).toBe(true);
    expect(isSchoolAdmin(org("school", "admin"))).toBe(true);
    expect(isSchoolAdmin(org("school", "teacher"))).toBe(false);
    expect(isSchoolAdmin(org("company", "owner"))).toBe(false);
    expect(isSchoolAdmin(null)).toBe(false);
  });

  it("explains a 403", () => {
    expect(schoolErrorText({ status: 403, message: "forbidden" })).toBe("School tools need a school admin account.");
    expect(schoolErrorText(new Error("offline"))).toBe("offline");
  });

  it("lists policies with locks", () => {
    const rows = policyRows({ ...DEFAULT_SCHOOL_POLICY, defaults: { ...DEFAULT_SCHOOL_POLICY.defaults, tutorMode: "socratic", allowFinalAnswers: false },
      locks: { tutorMode: true, allowFinalAnswers: false, transcriptsVisible: false }, retentionDays: 180 });
    expect(rows.find((r) => r.key === "tutorMode")).toMatchObject({ value: "Socratic", locked: true });
    expect(rows.find((r) => r.key === "allowFinalAnswers")).toMatchObject({ value: "Not allowed", locked: false });
    expect(rows.find((r) => r.key === "contentFilter")?.value).toBe("On");
    expect(rows.find((r) => r.key === "retentionDays")?.value).toBe("180 days");
    expect(rows.find((r) => r.key === "guardiansEnabled")?.value).toBe("Off");
  });

  it("formats counts", () => {
    const o = { counts: { classes: 12, teachers: 8, students: 1234, guardians: 40, admins: 1, under13: 3 },
      usage: { weeklyActive: 300, studyMinutes: 600 } } as unknown as SchoolOverview;
    const t = Object.fromEntries(countTiles(o).map((x) => [x.key, x.value]));
    expect(t).toMatchObject({ students: "1,234", studyMinutes: "10 h", weeklyActive: "300" });
  });
});
