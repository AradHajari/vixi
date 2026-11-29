// Learner profile (docs/education/CONTRACT.md §2.8): GET|PATCH /v1/edu/profile is the caller's own; defaults until
// set; validation; first-run flag; a self-declared under-13 turns on the agent's safety rules.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, makeEduApp, type EduTestApp, type User } from "./edu-helpers";
import { instanceToken, instHeaders, signup } from "./helpers";

let t: EduTestApp;
let a: User, b: User;
beforeAll(async () => {
  t = await makeEduApp();
  a = await signup(t, { email: "ada@profile.test" });
  b = await signup(t, { email: "bo@profile.test" });
});
afterAll(async () => { await t?.close(); });

describe("edu profile", () => {
  it("needs a signed-in user", async () => {
    expect((await call(t, "GET", "/v1/edu/profile")).status).toBe(401);
    expect((await call(t, "PATCH", "/v1/edu/profile", undefined, { role: "student" })).status).toBe(401);
  });

  it("starts empty, saves role/level/subjects, and is per user", async () => {
    const g = await call(t, "GET", "/v1/edu/profile", a);
    expect(g.status).toBe(200);
    expect(g.body).toEqual({ role: null, level: null, subjects: [], under13: false, onboardedAt: null, updatedAt: null });
    const p = await call(t, "PATCH", "/v1/edu/profile", a, { role: "teacher", level: "high", subjects: ["Biology", "Biology", "Chemistry"] });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ role: "teacher", level: "high", subjects: ["Biology", "Chemistry"], under13: false, onboardedAt: null });
    expect((await call(t, "GET", "/v1/edu/profile", a)).body.role).toBe("teacher");
    expect((await call(t, "GET", "/v1/edu/profile", b)).body.role).toBeNull();
    // partial patch keeps the rest
    const q = await call(t, "PATCH", "/v1/edu/profile", a, { subjects: [] });
    expect(q.body).toMatchObject({ role: "teacher", level: "high", subjects: [] });
  });

  it("marks the first run done and can reset it", async () => {
    const on = await call(t, "PATCH", "/v1/edu/profile", a, { onboarded: true });
    expect(typeof on.body.onboardedAt).toBe("string");
    const off = await call(t, "PATCH", "/v1/edu/profile", a, { onboarded: false });
    expect(off.body.onboardedAt).toBeNull();
  });

  it("rejects unknown roles, levels and fields", async () => {
    for (const bad of [{ role: "principal" }, { level: "kindergarten" }, { subjects: ["x".repeat(61)] }, { userId: "someone-else" }]) {
      expect((await call(t, "PATCH", "/v1/edu/profile", a, bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("a self-declared under-13 student gets the content filter and no browsing", async () => {
    const inst = instHeaders(instanceToken(t, b.auth.user.id));
    const before = await call(t, "GET", "/internal/edu/context", inst);
    expect(before.status).toBe(200);
    expect(before.body.safety).toMatchObject({ under13: false, browsing: true });
    await call(t, "PATCH", "/v1/edu/profile", b, { role: "student", under13: true });
    const after = await call(t, "GET", "/internal/edu/context", inst);
    expect(after.body.safety).toMatchObject({ schoolId: null, under13: true, contentFilter: true, browsing: false });
  });
});
