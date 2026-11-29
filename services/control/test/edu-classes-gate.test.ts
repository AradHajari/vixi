// Who may use classes (services/edu/school.ts): pure rules, no database. EDU_CLASSES_ENABLED is the "everyone"
// switch; with it off, classes are Vixi AI for schools (sales-provisioned school orgs).
import { describe, expect, it } from "vitest";
import { schoolsOnly, SCHOOLS_ONLY_MESSAGE } from "../src/lib/errors";
import { canJoinClass, canJoinWithCode, canSelfServeSchool, canUseClasses, type SchoolMember } from "../src/services/edu/school";

const member = { org: { id: "org-1", kind: "school" }, role: "teacher" } as unknown as SchoolMember;

describe("canUseClasses", () => {
  it("everyone when the flag is on; only school members when it is off", () => {
    expect(canUseClasses({ envOn: true, school: null })).toBe(true);
    expect(canUseClasses({ envOn: true, school: member })).toBe(true);
    expect(canUseClasses({ envOn: false, school: member })).toBe(true);
    expect(canUseClasses({ envOn: false, school: null })).toBe(false);
  });
});

describe("canJoinClass", () => {
  it("school classes stay joinable; personal classes only with the flag on", () => {
    expect(canJoinClass({ envOn: false, cls: { orgId: "org-1" } })).toBe(true);
    expect(canJoinClass({ envOn: false, cls: { orgId: null } })).toBe(false);
    expect(canJoinClass({ envOn: true, cls: { orgId: null } })).toBe(true);
    expect(canJoinClass({ envOn: true, cls: { orgId: "org-1" } })).toBe(true);
  });
});

describe("canJoinWithCode", () => {
  it("school classes admit only org members or already-invited people", () => {
    const cls = { orgId: "org-1" };
    expect(canJoinWithCode({ cls, isOrgMember: false })).toBe(false);
    expect(canJoinWithCode({ cls, isOrgMember: false, memberStatus: "removed" })).toBe(false);
    expect(canJoinWithCode({ cls, isOrgMember: true })).toBe(true);
    expect(canJoinWithCode({ cls, isOrgMember: false, memberStatus: "active" })).toBe(true);
    expect(canJoinWithCode({ cls: { orgId: null }, isOrgMember: false })).toBe(true);
  });
});

describe("canSelfServeSchool", () => {
  const qa = /^qa-[a-z0-9-]+@example\.com$/i;
  it("flag on, platform admins, or a self-serve email match", () => {
    expect(canSelfServeSchool({ envOn: true, isAdmin: false, email: "a@b.test" })).toBe(true);
    expect(canSelfServeSchool({ envOn: false, isAdmin: true, email: "a@b.test" })).toBe(true);
    expect(canSelfServeSchool({ envOn: false, isAdmin: false, email: "qa-teacher-1@example.com", selfServe: qa })).toBe(true);
    expect(canSelfServeSchool({ envOn: false, isAdmin: false, email: "QA-Teacher@Example.com", selfServe: qa })).toBe(true);
    expect(canSelfServeSchool({ envOn: false, isAdmin: false, email: "teacher@example.com", selfServe: qa })).toBe(false);
    expect(canSelfServeSchool({ envOn: false, isAdmin: false, email: "qa-x@example.com.evil.test", selfServe: qa })).toBe(false);
    expect(canSelfServeSchool({ envOn: false, isAdmin: false, email: "qa-teacher@example.com" })).toBe(false);
  });
});

describe("schoolsOnly", () => {
  it("is a 403 with the schools copy and the contact page", () => {
    const e = schoolsOnly();
    expect(e.status).toBe(403);
    expect(e.code).toBe("schools_only");
    expect(e.message).toBe(SCHOOLS_ONLY_MESSAGE);
    expect(e.details).toEqual({ contactPath: "/for/schools" });
    expect(SCHOOLS_ONLY_MESSAGE).not.toMatch(/\$|price|buy|subscribe|tavix|hermes/i);
  });
});
