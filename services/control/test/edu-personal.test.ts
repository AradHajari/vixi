// Personal-only v1 (contract §2.9): EDU_CLASSES_ENABLED off (class creation, join, invites, rotate and self-serve
// school orgs are 403 schools_only outside a provisioned school), personal grading batches (owner-only, bulk split without a roster, grading, review, exports,
// release refused) and LMS work through the teacher's own login (mock-api Canvas/Classroom fakes over HTTP).
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLmsFake } from "../../../packages/mock-api/src/lms";
import { classMembers, memberships, questionGrades, submissions, users } from "../src/db/schema";
import { ensurePersonalSpace } from "../src/lib/org";
import type { ChatRequest } from "../src/services/edu/llm";
import { createClass } from "../src/services/edu/classwork";
import { buildTemplatePdf } from "../src/services/edu/pdf";
import { call, type EduTestApp, FakeChat, makeEduApp, until, upload, type User } from "./edu-helpers";
import { instanceToken, instHeaders, signup } from "./helpers";

const fake = createLmsFake({ progressPolls: 1 });
const ocrNames: string[] = [];
const text = (r: ChatRequest) => r.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join(" "))).join("\n");
let rubricId = "";
const chat = new FakeChat((req) => {
  const s = text(req);
  if (s.includes("handwritten name")) return JSON.stringify({ name: ocrNames.shift() ?? null });
  return JSON.stringify({ applied_item_ids: rubricId ? [rubricId] : [], adjustments: [], feedback_md: "Show the units, e.g. $v = 3\\,m/s$.", confidence: 0.9 });
});

let t: EduTestApp;
let teacher: User, other: User, admin: User;
let schoolOrgId = "";

beforeAll(async () => {
  const base = await fake.listen();
  t = await makeEduApp({ chat, grader: true, env: { LMS_MOCK_URL: base, EDU_NAME_READ_CONCURRENCY: "1" }, fetch: (url, init) => fetch(url, init) });
  teacher = await signup(t); other = await signup(t); admin = await signup(t);
  await t.ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, admin.auth.user.id));
});
afterAll(async () => { await t?.app.close(); await fake.close(); });

describe("EDU_CLASSES_ENABLED off (default)", () => {
  const SCHOOLS_ONLY = { code: "schools_only", message: "Classes are part of Vixi AI for schools. Contact our team to set one up for your school.", details: { contactPath: "/for/schools" } };

  it("config says so; creating, joining, inviting and rotating a personal class are 403 schools_only", async () => {
    expect((await call(t, "GET", "/v1/config")).body.features.eduClasses).toBe(false);
    const r = await call(t, "POST", "/v1/edu/classes", teacher, { name: "Algebra" });
    expect(r.status).toBe(403);
    expect(r.body.error).toEqual(SCHOOLS_ONLY);
    // A provisioned personal class still exists and still reads, but can't be joined or grown from the app.
    const cls = await createClass(t.ctx, teacher.auth.user.id, { name: "Provisioned", subject: "", gradeLevel: "", section: "" });
    expect((await call(t, "GET", `/v1/edu/classes/${cls.id}`, teacher)).status).toBe(200);
    const j = await call(t, "POST", "/v1/edu/join", other, { code: cls.joinCode });
    expect(j.status).toBe(403);
    expect(j.body.error.code).toBe("schools_only");
    expect((await call(t, "POST", `/v1/edu/classes/${cls.id}/invites`, teacher, { emails: ["x@y.test"] })).status).toBe(403);
    expect((await call(t, "POST", `/v1/edu/classes/${cls.id}/join-code/rotate`, teacher)).status).toBe(403);
    // Not a member: still 404 (the gate never tells a stranger the class exists); a wrong code is still "no class".
    expect((await call(t, "POST", `/v1/edu/classes/${cls.id}/join-code/rotate`, other)).status).toBe(404);
    expect((await call(t, "POST", "/v1/edu/join", other, { code: "ZZZZZZZZ" })).status).toBe(404);
    expect(await t.ctx.db.select().from(classMembers).where(eq(classMembers.classId, cls.id))).toHaveLength(1);
  });

  it("school orgs are sales-provisioned: 403 schools_only for normal users, platform admins can still create them", async () => {
    const r = await call(t, "POST", "/v1/orgs", other, { name: "Maple School", kind: "school" });
    expect(r.status).toBe(403);
    expect(r.body.error).toEqual(SCHOOLS_ONLY);
    const a = await call(t, "POST", "/v1/orgs", admin, { name: "Maple School", kind: "school" });
    expect(a.status).toBe(201);
    expect(a.body.org.kind).toBe("school");
    schoolOrgId = a.body.org.id;
  });

  it("members of a provisioned school create classes and students join them with the flag off", async () => {
    const schoolTeacher = await signup(t), student = await signup(t);
    await t.ctx.db.insert(memberships).values({ orgId: schoolOrgId, userId: schoolTeacher.auth.user.id, role: "teacher", status: "active" });
    await t.ctx.db.update(users).set({ orgId: schoolOrgId }).where(eq(users.id, schoolTeacher.auth.user.id));
    await ensurePersonalSpace(t.ctx.db, schoolOrgId, { id: schoolTeacher.auth.user.id, name: "School Teacher" });
    const c = await call(t, "POST", "/v1/edu/classes", schoolTeacher, { name: "Algebra" });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body.orgId).toBe(schoolOrgId);
    // A school class takes only people the school added (school_invite_only otherwise).
    const outsider = await call(t, "POST", "/v1/edu/join", student, { code: c.body.joinCode });
    expect(outsider.status).toBe(403);
    expect(outsider.body.error.code).toBe("school_invite_only");
    await t.ctx.db.insert(memberships).values({ orgId: schoolOrgId, userId: student.auth.user.id, role: "student", status: "active" });
    const j = await call(t, "POST", "/v1/edu/join", student, { code: c.body.joinCode });
    expect(j.status, JSON.stringify(j.body)).toBe(200);
    expect(j.body).toMatchObject({ id: c.body.id, role: "student" });
    const ctxT = await call(t, "GET", "/internal/edu/context", instHeaders(instanceToken(t, schoolTeacher.auth.user.id)));
    expect(ctxT.body.features.classes).toBe(true);
  });

  it("the agent context reports classes off outside a school", async () => {
    const c = await call(t, "GET", "/internal/edu/context", instHeaders(instanceToken(t, teacher.auth.user.id)));
    expect(c.body.features).toEqual({ classes: false, aiGrading: true }); // grading's plan gate is off in makeEduApp
  });
});

describe("personal grading batch", () => {
  let id = "";
  let subIds: string[] = [];
  const Q = [{ id: "q1", label: "1", prompt_md: "A car goes 30 m in 10 s. Speed?", points: 4, expected_md: "3 m/s" }];

  it("creates a published, classless batch owned by the caller; listed newest first", async () => {
    const c = await call(t, "POST", "/v1/edu/assignments", teacher, { title: "Speed quiz", kind: "written", questions: Q });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ classId: null, status: "published", points: 4, counts: { submissions: 0, graded: 0, approved: 0 } });
    id = c.body.id;
    await call(t, "POST", "/v1/edu/assignments", teacher, { title: "Older? no, newer", kind: "essay" });
    const list = await call(t, "GET", "/v1/edu/assignments?personal=1", teacher);
    expect(list.body.map((b: { title: string }) => b.title)).toEqual(["Older? no, newer", "Speed quiz"]);
    expect((await call(t, "GET", "/v1/edu/assignments?personal=1", other)).body).toEqual([]);
    expect((await call(t, "GET", "/v1/edu/assignments", teacher)).status).toBe(400);
    expect((await call(t, "POST", "/v1/edu/assignments", teacher, { title: "x", kind: "lab" })).status).toBe(400);
  });

  it("is invisible to everyone else (404)", async () => {
    for (const [m, u, body] of [
      ["GET", `/v1/edu/assignments/${id}`], ["PATCH", `/v1/edu/assignments/${id}`, { title: "x" }], ["DELETE", `/v1/edu/assignments/${id}`],
      ["GET", `/v1/edu/assignments/${id}/rubric`], ["PUT", `/v1/edu/assignments/${id}/rubric`, { items: [] }], ["GET", `/v1/edu/assignments/${id}/submissions`],
      ["POST", `/v1/edu/assignments/${id}/grade`, {}], ["GET", `/v1/edu/assignments/${id}/summary`], ["GET", `/v1/edu/assignments/${id}/grades.csv`],
      ["GET", `/v1/edu/assignments/${id}/feedback.pdf`], ["POST", `/v1/edu/assignments/${id}/release`, {}], ["POST", `/v1/edu/assignments/${id}/passback`, {}],
      ["GET", `/v1/edu/assignments/${id}/template.pdf`], ["POST", `/v1/edu/assignments/${id}/bulk`, { blobs: ["edu/x.jpg"], split: "per_file" }],
    ] as const) {
      expect([m, u, (await call(t, m, u, other, body)).status]).toEqual([m, u, 404]);
    }
  });

  it("rubric, bulk split by name box without a roster, confirm with the names read", async () => {
    const r = await call(t, "PUT", `/v1/edu/assignments/${id}/rubric`, teacher, { items: [{ questionId: "q1", label: "Missing units", points: -1, kind: "deduction" }] });
    expect(r.status).toBe(200);
    rubricId = r.body.items[0].id;
    const pdf = await buildTemplatePdf("Scans", Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, label: String(i + 1), prompt_md: "Long question text. ".repeat(20), points: 3 })));
    const up = await upload(t, "/v1/blobs", teacher.headers, pdf.pdf, "application/pdf");
    ocrNames.push("Ava Chen", "Ben Okafor", "", "");
    const d = await call(t, "POST", `/v1/edu/assignments/${id}/bulk`, teacher, { blobs: [up.body.key], split: "pages_per_student", pagesPerStudent: 1, matchBy: "name_box" });
    expect(d.status).toBe(200);
    expect(d.body.draft.map((x: { studentId: string | null; studentName: string }) => [x.studentId, x.studentName])).toEqual([[null, "Ava Chen"], [null, "Ben Okafor"], [null, ""]]);
    const draft = d.body.draft.map((x: { studentName: string }, i: number) => ({ ...x, studentName: x.studentName || `Student ${i + 1}` }));
    const c = await call(t, "POST", `/v1/edu/assignments/${id}/bulk/confirm`, teacher, { draft });
    expect(c.status).toBe(200);
    expect(c.body.submissions.map((s: { studentName: string; studentId: null }) => [s.studentName, s.studentId])).toEqual([["Ava Chen", null], ["Ben Okafor", null], ["Student 3", null]]);
    subIds = c.body.submissions.map((s: { id: string }) => s.id);
    expect((await call(t, "POST", `/v1/edu/assignments/${id}/bulk/confirm`, other, { draft })).status).toBe(404);
  });

  it("grades, shows the summary, needs review; release is refused (no student accounts)", async () => {
    const g = await call(t, "POST", `/v1/edu/assignments/${id}/grade`, teacher, {});
    expect(g.status).toBe(202);
    await until(async () => (await call(t, "GET", `/v1/edu/grading-jobs/${g.body.id}`, teacher)).body.status === "done", 20_000);
    expect((await call(t, "GET", `/v1/edu/grading-jobs/${g.body.id}`, other)).status).toBe(404);
    const s = await call(t, "GET", `/v1/edu/assignments/${id}/summary`, teacher);
    expect(s.status).toBe(200);
    expect(s.body.rows).toHaveLength(3);
    expect(s.body.rows[0]).toMatchObject({ studentName: "Ava Chen", total: 3, max: 4, status: "graded", flagged: false });
    expect(s.body.stats).toEqual({ graded: 3, total: 3, mean: 3, median: 3 });
    expect(s.body.lms).toBeUndefined();
    const rel = await call(t, "POST", `/v1/edu/assignments/${id}/release`, teacher, {});
    expect(rel.status).toBe(409);
    expect(rel.body.error).toMatchObject({ code: "conflict", message: "No student accounts in a personal batch: export or pass back instead." });
    const pb = await call(t, "POST", `/v1/edu/assignments/${id}/passback`, teacher, {});
    expect(pb.status).toBe(409);
    expect(pb.body.error.code).toBe("not_in_lms");
    // Review: the teacher approves one grade (an edit), the batch counts follow.
    const subs = await call(t, "GET", `/v1/edu/assignments/${id}/submissions`, teacher);
    const grade = subs.body.submissions[0].grades[0];
    const p = await call(t, "PATCH", `/v1/edu/question-grades/${grade.id}`, teacher, { appliedItems: [], status: "edited" });
    expect(p.status).toBe(200);
    expect((await call(t, "POST", `/v1/edu/question-grades/${grade.id}/regrade`, other)).status).toBe(404);
    const list = await call(t, "GET", "/v1/edu/assignments?personal=1", teacher);
    expect(list.body.find((b: { id: string }) => b.id === id).counts).toEqual({ submissions: 3, graded: 3, approved: 1 });
  });

  it("exports grades CSV and feedback PDFs (one student, all students)", async () => {
    const csv = await t.app.inject({ method: "GET", url: `/v1/edu/assignments/${id}/grades.csv`, headers: teacher.headers });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body.trim().split(/\r?\n/)).toEqual(["student,Q1 (4),total", "Ava Chen,4,4", "Ben Okafor,3,3", "Student 3,3,3"]);
    const one = await t.app.inject({ method: "GET", url: `/v1/edu/submissions/${subIds[0]}/feedback.pdf`, headers: teacher.headers });
    expect(one.statusCode).toBe(200);
    expect(one.headers["content-type"]).toBe("application/pdf");
    expect(one.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await t.app.inject({ method: "GET", url: `/v1/edu/submissions/${subIds[0]}/feedback.pdf`, headers: other.headers })).statusCode).toBe(404);
    const all = await t.app.inject({ method: "GET", url: `/v1/edu/assignments/${id}/feedback.pdf`, headers: teacher.headers });
    expect(all.statusCode).toBe(200);
    const pages = await t.ctx.edu.pdf.pageCount(all.rawPayload);
    expect(pages).toBeGreaterThanOrEqual(3); // one section per student, each on its own page
  });

  it("the agent creates a batch without a class and gets a tavix-batch card", async () => {
    const h = instHeaders(instanceToken(t, teacher.auth.user.id));
    const a = await call(t, "POST", "/internal/edu/assignments", h, { title: "Lab report", kind: "written", questions: Q });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ status: "published", personal: true, url: `https://www.test/app/learn/batches/${a.body.id}`, cardMarkdown: `[Lab report](tavix-batch:${a.body.id})` });
    const r = await call(t, "POST", "/internal/edu/rubric", h, { assignmentId: a.body.id, items: [{ questionId: "q1", label: "Units", points: -1, kind: "deduction" }] });
    expect(r.body.cardMarkdown).toBe(`[Lab report](tavix-batch:${a.body.id})`);
    const s = await call(t, "GET", `/internal/edu/assignments/${a.body.id}/summary`, h);
    expect(s.body).toMatchObject({ rows: [], stats: { graded: 0, total: 0, mean: null, median: null } });
    expect((await call(t, "GET", `/internal/edu/assignments/${a.body.id}/summary`, instHeaders(instanceToken(t, other.auth.user.id)))).status).toBe(404);
  });
});

describe("LMS through the teacher's own login", () => {
  beforeAll(() => { fake.reset(); });
  let id = "";

  it("lists a course's work with handed-in counts", async () => {
    const w = await call(t, "GET", "/v1/edu/lms/canvas/courses/101/work", teacher);
    expect(w.status).toBe(200);
    expect(w.body.find((x: { id: string }) => x.id === "301")).toMatchObject({ title: "Quadratics quiz", maxPoints: 20, submissionCount: 6, passback: true });
    expect((await call(t, "GET", "/v1/edu/lms/moodle/courses/101/work", teacher)).status).toBe(400);
  });

  it("imports the work as a personal batch with the turned-in submissions; re-import adds nothing", async () => {
    const r = await call(t, "POST", "/v1/edu/lms/canvas/import", teacher, { courseId: "101", workId: "301" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ classId: null, title: "Quadratics quiz", points: 20, counts: { submissions: 6 }, lms: { provider: "canvas", id: "301", courseId: "101", assignmentId: "301", passback: true, origin: "lms" } });
    id = r.body.id;
    const rows = await t.ctx.db.select().from(submissions).where(eq(submissions.assignmentId, id));
    expect(rows.every((s) => s.source === "canvas" && !s.studentId && s.studentName && !s.studentName.startsWith("Student ") && s.lmsSubmissionId)).toBe(true);
    const again = await call(t, "POST", "/v1/edu/lms/canvas/import", teacher, { courseId: "101", workId: "301" });
    expect(again.body.id).toBe(id);
    expect(await t.ctx.db.select().from(submissions).where(eq(submissions.assignmentId, id))).toHaveLength(6);
    expect((await call(t, "POST", "/v1/edu/lms/canvas/import", teacher, { courseId: "101", workId: "999" })).status).toBe(404);
    expect((await call(t, "GET", `/v1/edu/assignments/${id}/summary`, teacher)).body.lms).toMatchObject({ provider: "canvas", courseId: "101" });
  });

  it("passes back approved totals only", async () => {
    const rows = await t.ctx.db.select().from(submissions).where(eq(submissions.assignmentId, id));
    const none = await call(t, "POST", `/v1/edu/assignments/${id}/passback`, teacher, {});
    expect(none.body).toEqual({ sent: 0, failed: [] });
    const asked = await call(t, "POST", `/v1/edu/assignments/${id}/passback`, teacher, { submissionIds: [rows[0]!.id] });
    expect(asked.body).toEqual({ sent: 0, failed: [{ submissionId: rows[0]!.id, error: "not_reviewed" }] });
    for (const s of rows.slice(0, 4)) {
      await t.ctx.db.update(submissions).set({ status: "reviewed", total: 17 }).where(eq(submissions.id, s.id));
      await t.ctx.db.insert(questionGrades).values({ submissionId: s.id, questionId: "q1", score: 17, max: 20, status: "approved", feedbackMd: "Factor first." });
    }
    const r = await call(t, "POST", `/v1/edu/assignments/${id}/passback`, teacher, {});
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ sent: 4, failed: [] });
    const graded = fake.state.c.submissions.filter((s) => s.assignment_id === 301 && s.score === 17);
    expect(graded).toHaveLength(4);
    const after = await t.ctx.db.select().from(submissions).where(eq(submissions.assignmentId, id));
    expect(after.filter((s) => s.status === "returned")).toHaveLength(4);
    expect((await call(t, "POST", `/v1/edu/assignments/${id}/passback`, other, {})).status).toBe(404);
  });

  it("the agent lists courses, work and imports with a batch card", async () => {
    const h = instHeaders(instanceToken(t, teacher.auth.user.id));
    expect((await call(t, "GET", "/internal/edu/lms/classroom/courses", h)).body.map((c: { id: string }) => c.id)).toContain("c-alg3");
    const w = await call(t, "GET", "/internal/edu/lms/classroom/courses/c-alg3/work", h);
    expect(w.body[0]).toMatchObject({ id: "cw-quad", submissionCount: 6 });
    const i = await call(t, "POST", "/internal/edu/lms/classroom/import", h, { courseId: "c-alg3", workId: "cw-quad" });
    expect(i.status).toBe(200);
    expect(i.body).toMatchObject({ imported: 6, lms: { provider: "classroom", courseWorkId: "cw-quad", courseId: "c-alg3", origin: "lms" }, cardMarkdown: expect.stringContaining("tavix-batch:") });
  });
});
