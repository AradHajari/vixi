// Vixi AI School (docs/education/CONTRACT.md §2.6): role gating on the school console, classes in a school org, school
// policy defaults + locks (inheritance, propagation, refusal), class spaces with the two-key ACL (a student of class A
// never retrieves class B material), roster → group sync, guardians (invite, verify, limited access, weekly digest),
// under-13 safety in the agent context, overview/lists/audit.
import type { OrgCurrent, SchoolOverview } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classes, documents, groupMembers, memberships, orgs, users } from "../src/db/schema";
import { eduEvents } from "../src/db/edu-schema";
import { ensurePersonalSpace } from "../src/lib/org";
import { runGuardianDigests } from "../src/services/edu/school";
import { call, fresh, makeEduApp, upload, type EduTestApp, type User } from "./edu-helpers";
import { instanceToken, instHeaders, signup } from "./helpers";

let t: EduTestApp;
let orgId: string;
let owner: User, admin: User, teacher: User, teacher2: User, studentA: User, studentB: User, outsider: User;
const id = (u: User) => u.auth.user.id;
const inst = (u: User) => instHeaders(instanceToken(t, id(u)));
/** After the clock jumps a week, access tokens expire: re-sign everyone's at the new time. */
async function refreshTokens() {
  for (const u of [owner, admin, teacher, teacher2, studentA, studentB, outsider]) u.headers = (await fresh(t, u)).headers as typeof u.headers;
}

/** A one-page PDF with one text line (valid xref offsets). */
function minimalPdf(text: string): Buffer {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}

async function member(role: "school_admin" | "teacher" | "student", email: string, name: string) {
  const u = await signup(t, { email });
  await t.ctx.db.insert(memberships).values({ orgId, userId: id(u), role, status: "active" });
  await t.ctx.db.update(users).set({ orgId, name }).where(eq(users.id, id(u)));
  await ensurePersonalSpace(t.ctx.db, orgId, { id: id(u), name });
  return u;
}

beforeAll(async () => {
  t = await makeEduApp({ env: { EDU_CLASSES_ENABLED: "1" } });
  owner = await signup(t, { email: "principal@lakeview.test" });
  const r = await call(t, "POST", "/v1/orgs", owner, { name: "Lakeview High", kind: "school" });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  orgId = (r.body as OrgCurrent).org.id;
  admin = await member("school_admin", "admin@lakeview.test", "Avery Admin");
  teacher = await member("teacher", "tara@lakeview.test", "Tara Teacher");
  teacher2 = await member("teacher", "theo@lakeview.test", "Theo Teacher");
  studentA = await member("student", "sam@lakeview.test", "Sam Student");
  studentB = await member("student", "bea@lakeview.test", "Bea Student");
  outsider = await signup(t, { email: "solo@else.test" });
});
afterAll(async () => { await t?.close(); });

let classA: { id: string; joinCode: string; policy: Record<string, unknown>; orgId?: string; locks?: Record<string, boolean> };
let classB: { id: string; joinCode: string };

describe("role gating", () => {
  it("only owners/admins/school_admins of a school org reach the console", async () => {
    for (const u of [owner, admin]) expect((await call(t, "GET", "/v1/edu/school", u)).status).toBe(200);
    for (const u of [teacher, studentA, outsider]) expect((await call(t, "GET", "/v1/edu/school", u)).status).toBe(403);
    expect((await call(t, "PATCH", "/v1/edu/school/policy", teacher, { contentFilter: false })).status).toBe(403);
    // A company org's admin is refused too (school tools need kind 'school').
    const boss = await signup(t, { email: "boss@acme.test" });
    expect((await call(t, "POST", "/v1/orgs", boss, { name: "Acme" })).status).toBe(201);
    expect((await call(t, "GET", "/v1/edu/school", boss)).status).toBe(403);
  });

  it("teachers create classes in the school (with a class space); students can't; outsiders create personal classes", async () => {
    const a = await call(t, "POST", "/v1/edu/classes", teacher, { name: "Biology 9", subject: "Biology" });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    classA = a.body;
    expect(classA.orgId).toBe(orgId);
    const [row] = await t.ctx.db.select().from(classes).where(eq(classes.id, classA.id));
    expect(row!.spaceId).toBeTruthy();
    expect(row!.groupId).toBeTruthy();
    classB = (await call(t, "POST", "/v1/edu/classes", teacher2, { name: "Chemistry 10" })).body;
    expect((await call(t, "POST", "/v1/edu/classes", studentA, { name: "Nope" })).status).toBe(403);
    const solo = await call(t, "POST", "/v1/edu/classes", outsider, { name: "Home study" });
    expect(solo.status).toBe(201);
    expect(solo.body.orgId).toBeUndefined();
    // Students join by code → roster mirrored into the class group.
    expect((await call(t, "POST", "/v1/edu/join", studentA, { code: classA.joinCode })).status).toBe(200);
    expect((await call(t, "POST", "/v1/edu/join", studentB, { code: classB.joinCode })).status).toBe(200);
    // An outsider (not in the school, not invited) cannot join a school class with a valid code.
    const out = await call(t, "POST", "/v1/edu/join", outsider, { code: classA.joinCode });
    expect(out.status).toBe(403);
    expect(out.body.error?.code ?? out.body.code).toBe("school_invite_only");
    const g = await t.ctx.db.select().from(groupMembers).where(eq(groupMembers.groupId, row!.groupId!));
    expect(g.map((x) => x.userId).sort()).toEqual([id(teacher), id(studentA)].sort());
  });

  it("school_admin sees every org class; students see only theirs in /edu/classes", async () => {
    const all = await call(t, "GET", "/v1/edu/school/classes", admin);
    expect(all.body.map((c: { name: string }) => c.name).sort()).toEqual(["Biology 9", "Chemistry 10"]);
    const mine = await call(t, "GET", "/v1/edu/classes", studentA);
    expect(mine.body.map((c: { id: string }) => c.id)).toEqual([classA.id]);
    expect((await call(t, "GET", `/v1/edu/classes/${classB.id}`, studentA)).status).toBe(404);
  });
});

describe("policy inheritance and locks", () => {
  it("defaults apply to new classes, locks clamp existing ones, loosening a locked field is refused", async () => {
    const p = await call(t, "PATCH", "/v1/edu/school/policy", admin, { defaults: { tutorMode: "socratic", allowFinalAnswers: false }, locks: { tutorMode: true } });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.policy).toMatchObject({ defaults: { tutorMode: "socratic", allowFinalAnswers: false }, locks: { tutorMode: true, allowFinalAnswers: false } });
    // existing class: created as student_choice, now clamped + lock flag
    const a = await call(t, "GET", `/v1/edu/classes/${classA.id}`, teacher);
    expect(a.body.policy.tutorMode).toBe("socratic");
    expect(a.body.locks).toEqual({ tutorMode: true });
    expect(a.body.policy.allowFinalAnswers).toBe(true); // unlocked defaults don't rewrite existing classes
    // new class inherits defaults
    const c = await call(t, "POST", "/v1/edu/classes", teacher, { name: "Biology 9 (B)" });
    expect(c.body.policy).toMatchObject({ tutorMode: "socratic", allowFinalAnswers: false });
    // locked field: looser refused (class create and patch, assignment override); unlocked field free
    expect((await call(t, "POST", "/v1/edu/classes", teacher, { name: "X", policy: { tutorMode: "explain" } })).body.error.code).toBe("policy_locked");
    const loose = await call(t, "PATCH", `/v1/edu/classes/${classA.id}`, teacher, { policy: { tutorMode: "student_choice" } });
    expect(loose.status).toBe(403);
    expect(loose.body.error).toMatchObject({ code: "policy_locked" });
    expect((await call(t, "POST", `/v1/edu/classes/${classA.id}/assignments`, teacher, { title: "HW", kind: "written", policy: { tutorMode: "cram" } })).status).toBe(403);
    // TST-sw0-w-017: the agent's internal route enforces the same locks
    const viaAgent = await call(t, "POST", "/internal/edu/assignments", inst(teacher), { classId: classA.id, title: "HW via agent", kind: "written", policy: { tutorMode: "cram" } });
    expect(viaAgent.status).toBe(403);
    expect(viaAgent.body.error.code).toBe("policy_locked");
    expect((await call(t, "PATCH", `/v1/edu/classes/${classA.id}`, teacher, { policy: { allowFinalAnswers: false } })).status).toBe(200);
    // the agent context sees the clamped policy
    const ctxRes = await call(t, "GET", "/internal/edu/context", inst(studentA));
    expect(ctxRes.body.classes.find((x: { id: string }) => x.id === classA.id).policy.tutorMode).toBe("socratic");
    // unlock → the class's own setting shows again
    await call(t, "PATCH", "/v1/edu/school/policy", admin, { locks: { tutorMode: false } });
    const after = await call(t, "GET", `/v1/edu/classes/${classA.id}`, teacher);
    expect(after.body.policy.tutorMode).toBe("student_choice");
    expect(after.body.locks).toEqual({});
    await call(t, "PATCH", "/v1/edu/school/policy", admin, { locks: { tutorMode: true } });
    const audit = await call(t, "GET", "/v1/edu/school/audit", admin);
    expect(audit.body.filter((e: { action: string }) => e.action === "edu.school.policy").length).toBeGreaterThanOrEqual(3);
    expect(audit.body.find((e: { action: string }) => e.action === "edu.school.policy").meta.changed).toContain("locks.tutorMode");
    expect(audit.body.some((e: { action: string }) => e.action === "edu.roster.add")).toBe(true);
  });
});

describe("class spaces (two-key ACL)", () => {
  async function publish(teacherU: User, classId: string, title: string, text: string) {
    const up = await upload(t, "/v1/blobs?name=notes.pdf", teacherU.headers, minimalPdf(text), "application/pdf");
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const m = await call(t, "POST", `/v1/edu/classes/${classId}/materials`, teacherU, { title, kind: "file", ref: up.body.key, published: true });
    expect(m.status, JSON.stringify(m.body)).toBe(201);
    return m.body as { id: string };
  }

  it("published material is searchable by the class only; unpublish and roster removal take it away", async () => {
    const mA = await publish(teacher, classA.id, "Photosynthesis notes", "Photosynthesis turns light into chemical energy in chloroplasts");
    await publish(teacher2, classB.id, "Titration lab", "Titration measures concentration with a burette and indicator");
    const [m] = await t.ctx.db.select().from(documents).where(eq(documents.externalId, mA.id));
    expect(m?.contentHash).toBeTruthy(); // ingested (inline queue)

    const hitA = await call(t, "POST", "/internal/edu/search", inst(studentA), { classId: classA.id, query: "photosynthesis chloroplasts" });
    expect(hitA.status).toBe(200);
    expect(hitA.body[0].text).toContain("chloroplasts");
    expect(hitA.body[0].sourceId).toBe(m!.id);
    // class B: not a member → 404; enterprise search never returns class B material to student A
    expect((await call(t, "POST", "/internal/edu/search", inst(studentA), { classId: classB.id, query: "titration burette" })).status).toBe(404);
    const ks = await call(t, "POST", "/v1/knowledge/search", studentA, { query: "titration burette indicator" });
    expect(ks.status).toBe(200);
    expect(ks.body.results.map((r: { title: string }) => r.title)).not.toContain("Titration lab");
    const ksA = await call(t, "POST", "/v1/knowledge/search", studentA, { query: "photosynthesis chloroplasts" });
    expect(ksA.body.results.map((r: { title: string }) => r.title)).toContain("Photosynthesis notes");
    // student B (class B) can retrieve B but not A
    const kb = await call(t, "POST", "/v1/knowledge/search", studentB, { query: "photosynthesis chloroplasts" });
    expect(kb.body.results.map((r: { title: string }) => r.title)).not.toContain("Photosynthesis notes");

    // unpublish → gone from the space
    expect((await call(t, "PATCH", `/v1/edu/materials/${mA.id}`, teacher, { published: false })).status).toBe(200);
    expect((await call(t, "POST", "/internal/edu/search", inst(studentA), { classId: classA.id, query: "photosynthesis chloroplasts" })).body).toEqual([]);
    await call(t, "PATCH", `/v1/edu/materials/${mA.id}`, teacher, { published: true });
    expect((await call(t, "POST", "/internal/edu/search", inst(studentA), { classId: classA.id, query: "photosynthesis" })).body.length).toBeGreaterThan(0);
    // removed from the class → the group drops them → no space key
    expect((await call(t, "DELETE", `/v1/edu/classes/${classA.id}/members/${id(studentA)}`, teacher)).status).toBe(204);
    const gone = await call(t, "POST", "/v1/knowledge/search", studentA, { query: "photosynthesis chloroplasts" });
    expect(gone.body.results.map((r: { title: string }) => r.title)).not.toContain("Photosynthesis notes");
    expect((await call(t, "POST", "/v1/edu/join", studentA, { code: classA.joinCode })).status).toBe(200);
  });
});

describe("guardians", () => {
  let token = "";
  let parent: User;
  it("invite needs summaries on, sends an email, and verifies only for the invited address", async () => {
    expect((await call(t, "POST", "/v1/edu/school/guardians", admin, { studentId: id(studentA), email: "pat@home.test" })).status).toBe(409);
    await call(t, "PATCH", "/v1/edu/school/policy", admin, { guardiansEnabled: true });
    expect((await call(t, "POST", "/v1/edu/school/guardians", admin, { studentId: id(teacher), email: "x@home.test" })).status).toBe(404);
    const g = await call(t, "POST", "/v1/edu/school/guardians", admin, { studentId: id(studentA), email: "Pat@Home.test" });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    expect(g.body).toMatchObject({ status: "invited", guardianEmail: "pat@home.test", studentName: "Sam Student" });
    const n = t.email.notices.find((x) => x.kind === "guardian_invite" && x.to === "pat@home.test")!;
    expect(n.text).not.toContain("Hermes");
    token = new URL(n.url!).searchParams.get("token")!;
    const wrong = await signup(t, { email: "mallory@home.test" });
    expect((await call(t, "POST", "/v1/edu/guardians/verify", wrong, { token })).status).toBe(403);
    parent = await signup(t, { email: "pat@home.test" });
    const v = await call(t, "POST", "/v1/edu/guardians/verify", parent, { token });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.status).toBe("verified");
    expect((await call(t, "POST", "/v1/edu/guardians/verify", parent, { token })).status).toBe(404); // one use
    const [mm] = await t.ctx.db.select().from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, id(parent))));
    expect(mm?.role).toBe("guardian");
  });

  it("guardian access is limited to the summary", async () => {
    const asg = await call(t, "POST", `/v1/edu/classes/${classA.id}/assignments`, teacher, { title: "Cell diagram", kind: "written", dueAt: new Date(t.clock.now() + 2 * 86_400_000).toISOString() });
    expect((await call(t, "POST", `/v1/edu/assignments/${asg.body.id}/publish`, teacher, {})).status).toBe(200);
    const s = await call(t, "GET", "/v1/edu/guardian/summary", parent);
    expect(s.status).toBe(200);
    expect(s.body).toHaveLength(1);
    expect(s.body[0]).toMatchObject({ studentName: "Sam Student", schoolName: "Lakeview High" });
    expect(s.body[0].due.map((d: { title: string }) => d.title)).toContain("Cell diagram");
    expect((await call(t, "GET", `/v1/edu/classes/${classA.id}`, parent)).status).toBe(404);
    expect((await call(t, "GET", `/v1/edu/classes/${classA.id}/materials`, parent)).status).toBe(404);
    expect((await call(t, "GET", "/v1/edu/school", parent)).status).toBe(403);
    const ks = await call(t, "POST", "/v1/knowledge/search", parent, { query: "photosynthesis chloroplasts" });
    expect(ks.body.results ?? []).toEqual([]);
    // the other student's guardian summary is never reachable
    expect((await call(t, "GET", "/v1/edu/guardian/summary", studentB)).body).toEqual([]);
  });

  it("weekly digest: once per 7 days through the email transport", async () => {
    const before = t.email.notices.filter((x) => x.kind === "guardian_digest").length;
    expect((await runGuardianDigests(t.ctx)).sent).toBe(1);
    const d = t.email.notices.filter((x) => x.kind === "guardian_digest");
    expect(d.length).toBe(before + 1);
    expect(d.at(-1)).toMatchObject({ to: "pat@home.test" });
    expect(d.at(-1)!.text).toContain("Cell diagram");
    expect(d.at(-1)!.text).toContain("Study streak");
    expect((await runGuardianDigests(t.ctx)).sent).toBe(0);
    t.clock.advance(7 * 86_400_000);
    await refreshTokens();
    expect((await runGuardianDigests(t.ctx)).sent).toBe(1);
    // summaries off → nothing goes out
    await call(t, "PATCH", "/v1/edu/school/policy", admin, { guardiansEnabled: false });
    t.clock.advance(7 * 86_400_000);
    await refreshTokens();
    expect((await runGuardianDigests(t.ctx)).sent).toBe(0);
    await call(t, "PATCH", "/v1/edu/school/policy", admin, { guardiansEnabled: true });
  });
});

describe("TST-sw2-w-003: retention and legal hold", () => {
  it("learning events past the school's retention are purged, except while the organization is under legal hold", async () => {
    const old = new Date(t.clock.now() - 400 * 86_400_000);
    await t.ctx.db.insert(eduEvents).values({ userId: id(studentA), kind: "card_review", at: old, payload: {} } as never);
    await t.ctx.db.update(orgs).set({ legalHold: true }).where(eq(orgs.id, orgId));
    expect((await runGuardianDigests(t.ctx)).purged).toBe(0);
    expect((await t.ctx.db.select().from(eduEvents).where(eq(eduEvents.at, old))).length).toBe(1);
    await t.ctx.db.update(orgs).set({ legalHold: false }).where(eq(orgs.id, orgId));
    expect((await runGuardianDigests(t.ctx)).purged).toBeGreaterThanOrEqual(1);
    expect((await t.ctx.db.select().from(eduEvents).where(eq(eduEvents.at, old))).length).toBe(0);
  });
});

describe("under-13 safety and the console lists", () => {
  it("flags a student under 13 → content filter on, no browsing in the agent context", async () => {
    const before = await call(t, "GET", "/internal/edu/context", inst(studentA));
    expect(before.body.safety).toMatchObject({ schoolId: orgId, under13: false, contentFilter: true, browsing: true });
    expect((await call(t, "GET", "/internal/edu/context", inst(teacher))).body.safety).toMatchObject({ contentFilter: false, browsing: true });
    expect((await call(t, "GET", "/internal/edu/context", inst(outsider))).body.safety).toEqual({ schoolId: null, under13: false, contentFilter: false, browsing: true });
    const p = await call(t, "PATCH", `/v1/edu/school/students/${id(studentA)}`, admin, { under13: true });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ under13: true, guardians: 1 });
    expect((await call(t, "PATCH", `/v1/edu/school/students/${id(teacher)}`, admin, { under13: true })).status).toBe(404);
    const after = await call(t, "GET", "/internal/edu/context", inst(studentA));
    expect(after.body.safety).toMatchObject({ under13: true, contentFilter: true, browsing: false });
    // school content filter off: older students unfiltered, under-13 still filtered
    await call(t, "PATCH", "/v1/edu/school/policy", admin, { contentFilter: false });
    expect((await call(t, "GET", "/internal/edu/context", inst(studentB))).body.safety.contentFilter).toBe(false);
    expect((await call(t, "GET", "/internal/edu/context", inst(studentA))).body.safety.contentFilter).toBe(true);
  });

  it("overview, people search, export", async () => {
    const o = (await call(t, "GET", "/v1/edu/school", admin)).body as SchoolOverview;
    expect(o.org).toMatchObject({ name: "Lakeview High", kind: "school" });
    expect(o.counts).toMatchObject({ classes: 3, teachers: 2, students: 2, guardians: 1, admins: 2, under13: 1 });
    expect(o.usage.daily).toHaveLength(7);
    expect(o.policy.guardiansEnabled).toBe(true);
    const ts = await call(t, "GET", "/v1/edu/school/teachers?q=tara", admin);
    expect(ts.body.map((p: { name: string }) => p.name)).toEqual(["Tara Teacher"]);
    expect(ts.body[0].classes).toBe(2);
    const ss = await call(t, "GET", "/v1/edu/school/students", admin);
    expect(ss.body.map((p: { name: string }) => p.name)).toEqual(["Bea Student", "Sam Student"]);
    const ex = await call(t, "GET", "/v1/edu/school/export", admin);
    expect(ex.status).toBe(200);
    expect(ex.body).toMatchObject({ org: { name: "Lakeview High" }, guardians: [{ guardianEmail: "pat@home.test" }] });
    expect(ex.body.classes).toHaveLength(3);
  });
});
