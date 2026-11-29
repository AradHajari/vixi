// LMS routes (contract §2.5, L1.9) against the mock-api Google Classroom/Drive and Canvas fakes over real HTTP, with
// real Postgres/Redis: link, roster/coursework/submissions sync (idempotent), publish → createCoursework, release
// passback (Classroom success + not-allowed, Canvas bulk grades).
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLmsFake } from "../../../packages/mock-api/src/lms";
import { assignments, lmsSyncRuns, questionGrades, submissions } from "../src/db/schema";
import { call, type EduTestApp, makeEduApp, type User } from "./edu-helpers";
import { signup } from "./helpers";

const fake = createLmsFake({ progressPolls: 2 });
let t: EduTestApp;
let teacher: User;
let ava: User, liam: User;

beforeAll(async () => {
  const base = await fake.listen();
  t = await makeEduApp({ env: { LMS_MOCK_URL: base, EDU_CLASSES_ENABLED: "1" }, fetch: (url, init) => fetch(url, init) });
  teacher = await signup(t);
  ava = await signup(t, { email: "ava.chen@school.test" });
  liam = await signup(t, { email: "Liam.Patel@school.test" });
});
afterAll(async () => { await t?.app.close(); await fake.close(); });

const newClass = async (name: string) => (await call(t, "POST", "/v1/edu/classes", teacher, { name })).body.id as string;
const subsOf = (assignmentId: string) => t.ctx.db.select().from(submissions).where(eq(submissions.assignmentId, assignmentId));
const runsOf = (classId: string) => t.ctx.db.select().from(lmsSyncRuns).where(eq(lmsSyncRuns.classId, classId)).orderBy(lmsSyncRuns.startedAt);
async function review(ids: string[], total: number, feedback = "") {
  for (const id of ids) {
    await t.ctx.db.update(submissions).set({ status: "reviewed", total }).where(eq(submissions.id, id));
    if (feedback) await t.ctx.db.insert(questionGrades).values({ submissionId: id, questionId: "q1", score: total, max: 20, status: "approved", feedbackMd: feedback });
  }
}

describe("status, courses, link", () => {
  it("lists connection status and courses for both providers", async () => {
    const s = await call(t, "GET", "/v1/edu/lms/status", teacher);
    expect(s.body).toEqual({ classroom: { connected: true, missingScopes: [] }, canvas: { connected: true, host: "canvas.mock" } });
    const g = await call(t, "GET", "/v1/edu/lms/classroom/courses", teacher);
    expect(g.status).toBe(200);
    expect(g.body.map((c: { id: string }) => c.id)).toEqual(["c-alg3", "c-geo5", "c-calc"]);
    expect(g.body[0]).toMatchObject({ name: "Period 3 Algebra", section: "Period 3", url: "https://classroom.google.com/c/c-alg3" });
    const c = await call(t, "GET", "/v1/edu/lms/canvas/courses", teacher);
    expect(c.body.find((x: { id: string }) => x.id === "101")).toMatchObject({ name: "Period 3 Algebra", students: 6 });
    expect((await call(t, "GET", "/v1/edu/lms/moodle/courses", teacher)).status).toBe(400);
  });

  it("links a class (teacher only, course must exist, idempotent)", async () => {
    const id = await newClass("Algebra P3");
    expect((await call(t, "POST", `/v1/edu/classes/${id}/lms/link`, ava, { provider: "classroom", courseId: "c-alg3" })).status).toBe(404);
    expect((await call(t, "POST", `/v1/edu/classes/${id}/lms/link`, teacher, { provider: "classroom", courseId: "nope" })).status).toBe(404);
    const r = await call(t, "POST", `/v1/edu/classes/${id}/lms/link`, teacher, { provider: "classroom", courseId: "c-alg3" });
    expect(r.status).toBe(200);
    expect(r.body.lms).toMatchObject({ provider: "classroom", courseId: "c-alg3" });
    const again = await call(t, "POST", `/v1/edu/classes/${id}/lms/link`, teacher, { provider: "classroom", courseId: "c-alg3" });
    expect(again.body.lms.linkedAt).toBe(r.body.lms.linkedAt);
    const canvas = await call(t, "POST", `/v1/edu/classes/${await newClass("C")}/lms/link`, teacher, { provider: "canvas", courseId: "101" });
    expect(canvas.body.lms).toMatchObject({ provider: "canvas", courseId: "101", host: "canvas.mock" });
  });

  it("sync needs a linked class", async () => {
    const id = await newClass("Unlinked");
    const r = await call(t, "POST", `/v1/edu/classes/${id}/lms/sync`, teacher, { kinds: ["roster"] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("not_linked");
    expect((await call(t, "POST", `/v1/edu/classes/${id}/lms/sync`, teacher, { kinds: ["grades"] })).status).toBe(400);
  });
});

describe("Google Classroom: sync, publish, passback", () => {
  let classId: string;
  let imported: string;
  beforeAll(async () => {
    fake.reset();
    classId = await newClass("Algebra P3 (Classroom)");
    await call(t, "POST", `/v1/edu/classes/${classId}/lms/link`, teacher, { provider: "classroom", courseId: "c-alg3" });
  });

  it("roster: matches emails to accounts, keeps the rest as roster-only, re-sync is a no-op", async () => {
    const r = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["roster"] });
    expect(r.status).toBe(200);
    expect(r.body.runs).toHaveLength(1);
    expect(r.body.runs[0]).toMatchObject({ kind: "roster", status: "done", counts: { total: 6, added: 2, rosterOnly: 4 }, error: null });
    const members = await call(t, "GET", `/v1/edu/classes/${classId}/members`, teacher);
    const students = members.body.filter((m: { role: string }) => m.role === "student");
    expect(students.map((m: { userId: string }) => m.userId).sort()).toEqual([ava.auth.user.id, liam.auth.user.id].sort());
    const roster = await call(t, "GET", `/v1/edu/classes/${classId}/lms/roster`, teacher);
    expect(roster.body).toHaveLength(6);
    expect(roster.body.find((e: { email: string }) => e.email === "ava.chen@school.test")).toMatchObject({ lmsUserId: "s-1", userId: ava.auth.user.id, name: "Ava Chen" });
    expect(roster.body.filter((e: { userId: string | null }) => e.userId === null)).toHaveLength(4);
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/lms/roster`, ava)).status).toBe(403);

    const again = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["roster"] });
    expect(again.body.runs[0].counts).toEqual({ total: 6, matched: 2, rosterOnly: 4 });
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/lms/roster`, teacher)).body).toHaveLength(6);
    const links = await t.ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from lms_links where provider = 'classroom'`);
    expect(links[0]!.n).toBe(2);
  });

  it("coursework: imports LMS assignments as published written work, re-sync is a no-op", async () => {
    const r = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["coursework"] });
    expect(r.body.runs[0]).toMatchObject({ kind: "coursework", status: "done", counts: { total: 1, imported: 1 } });
    const list = await call(t, "GET", `/v1/edu/classes/${classId}/assignments`, teacher);
    expect(list.body).toHaveLength(1);
    const a = list.body[0];
    imported = a.id;
    expect(a).toMatchObject({
      title: "Quadratics quiz", kind: "written", status: "published", points: 20, dueAt: "2026-10-20T23:59:00.000Z",
      instructionsMd: "Solve problems 1-6. Show your work.", lms: { provider: "classroom", id: "cw-quad", passback: false },
    });
    // Matched students got missing-work rows.
    expect((await subsOf(imported)).map((s) => s.status)).toEqual(["missing", "missing"]);
    const again = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["coursework"] });
    expect(again.body.runs[0].counts).toEqual({ total: 1, unchanged: 1 });
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/assignments`, teacher)).body).toHaveLength(1);
  });

  it("submissions: downloads attachments into page images (PDF rendered, Google Doc exported), idempotent", async () => {
    const r = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["submissions"] });
    expect(r.body.runs[0]).toMatchObject({ kind: "submissions", status: "done" });
    expect(r.body.runs[0].counts).toMatchObject({ assignments: 1, imported: 6 });
    const rows = await subsOf(imported);
    expect(rows).toHaveLength(6); // the two missing rows were filled, four roster-only rows created
    expect(rows.every((s) => s.status === "submitted" && s.source === "classroom" && s.pages.length >= 1)).toBe(true);
    const a = rows.find((s) => s.studentId === ava.auth.user.id)!;
    expect(a).toMatchObject({ lmsSubmissionId: "sub-1", late: false, studentName: "Test User" });
    const blob = await t.ctx.db.execute<{ mime: string; width: number }>(sql`select mime, width from blobs where key = ${a.pages[0]!.blob}`);
    expect(blob[0]).toMatchObject({ mime: "image/jpeg" });
    expect(blob[0]!.width).toBeGreaterThan(100); // a rendered PDF page
    const liamRow = rows.find((s) => s.studentId === liam.auth.user.id)!;
    expect((await t.ctx.db.execute<{ mime: string }>(sql`select mime from blobs where key = ${liamRow.pages[0]!.blob}`))[0]!.mime).toBe("image/png");
    const mia = rows.find((s) => s.studentName === "Mia Johnson")!;
    expect(mia).toMatchObject({ studentId: null, late: true, lmsSubmissionId: "sub-5" });
    expect(rows.find((s) => s.studentName === "Sofia Garcia")!.pages.length).toBeGreaterThanOrEqual(1); // Google Doc → PDF
    // Teachers can read the imported pages; the student sees their own.
    const view = await call(t, "GET", `/v1/edu/submissions/${a.id}`, ava);
    expect(view.status).toBe(200);
    expect(view.body.pages[0].url).toContain(a.pages[0]!.blob);

    const again = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["submissions"] });
    expect(again.body.runs[0].counts).toMatchObject({ unchanged: 6 });
    expect(again.body.runs[0].counts.imported).toBeUndefined();
    expect(await subsOf(imported)).toHaveLength(6);
  });

  it("a roster-only student who signs up later is matched and gets their imported submission", async () => {
    const noah = await signup(t, { email: "noah.kim@school.test" });
    const r = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["submissions", "roster"] });
    expect(r.body.runs.map((x: { kind: string }) => x.kind)).toEqual(["roster", "submissions"]);
    expect(r.body.runs[0].counts).toMatchObject({ added: 1, matched: 2, rosterOnly: 3 });
    expect(r.body.runs[1].counts).toMatchObject({ attached: 1, unchanged: 6 });
    const rows = await subsOf(imported);
    expect(rows).toHaveLength(6); // the placeholder "missing" row was merged away
    expect(rows.find((s) => s.lmsSubmissionId === "sub-4")).toMatchObject({ studentId: noah.auth.user.id, status: "submitted" });
  });

  it("release with lms on Classroom coursework Vixi AI didn't create: 409 with guidance, still released in Vixi AI", async () => {
    const rows = await subsOf(imported);
    const two = rows.filter((s) => s.studentId).slice(0, 2).map((s) => s.id);
    await review(two, 17, "Good factoring.");
    const r = await call(t, "POST", `/v1/edu/assignments/${imported}/release`, teacher, { lms: true });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("lms_passback_not_allowed");
    expect(r.body.error.message).toMatch(/only lets the app that created an assignment write its grades/);
    expect(r.body.error.details.released.sort()).toEqual([...two].sort());
    expect(r.body.error.details.lmsStatus).toBe("not_allowed");
    expect(r.body.error.details.lms.results.every((x: { ok: boolean; error: string }) => !x.ok && x.error === "passback_not_allowed")).toBe(true);
    expect((await subsOf(imported)).filter((s) => s.status === "released").map((s) => s.id).sort()).toEqual([...two].sort());
    const [a] = await t.ctx.db.select().from(assignments).where(eq(assignments.id, imported));
    expect(a!.lms!.passback).toBe(false);
    expect(fake.state.g.submissions.filter((s) => s.courseWorkId === "cw-quad").every((s) => s.state === "TURNED_IN")).toBe(true);
    const runs = await runsOf(classId);
    expect(runs.at(-1)).toMatchObject({ kind: "grades", status: "done", counts: { posted: 0, failed: 2 } });
  });

  it("publish {lms:true} creates the coursework once; release posts + returns grades for Vixi AI submissions", async () => {
    const created = await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, teacher, {
      title: "Factoring practice", kind: "written", instructionsMd: "Factor each expression.", points: 20, dueAt: "2026-10-25T15:00:00Z",
      questions: [{ id: "q1", label: "1", prompt_md: "Factor x^2-1", points: 20 }],
    });
    const id = created.body.id as string;
    const pub = await call(t, "POST", `/v1/edu/assignments/${id}/publish`, teacher, { lms: true });
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ status: "published", lmsStatus: "created", lms: { provider: "classroom", passback: true } });
    const cw = fake.state.g.courseWork.find((c) => c.id === pub.body.lms.id)!;
    expect(cw).toMatchObject({ title: "Factoring practice", maxPoints: 20, associatedWithDeveloper: true, dueDate: { year: 2026, month: 10, day: 25 } });
    expect(JSON.stringify(cw.materials)).toContain(`/app/learn/assignments/${id}`);
    const again = await call(t, "POST", `/v1/edu/assignments/${id}/publish`, teacher, { lms: true });
    expect(again.body.lmsStatus).toBe("exists");
    expect(fake.state.g.courseWork.filter((c) => c.title === "Factoring practice")).toHaveLength(1);
    // Coursework sync sees it as ours: no duplicate, Vixi AI text kept.
    const sync = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["coursework"] });
    expect(sync.body.runs[0].counts).toEqual({ total: 2, unchanged: 2 });

    // Ava hands in through Vixi AI; Liam's work is reviewed too but he has no LMS submission mapping issue either.
    const sub = await call(t, "POST", `/v1/edu/assignments/${id}/submissions`, ava, { textMd: "(x-1)(x+1)" });
    expect(sub.status).toBe(201);
    await review([sub.body.id], 18, "Correct, show the difference of squares.");
    const rel = await call(t, "POST", `/v1/edu/assignments/${id}/release`, teacher, { lms: true });
    expect(rel.status).toBe(200);
    expect(rel.body).toMatchObject({ released: [sub.body.id], lmsStatus: "posted", lms: { provider: "classroom", status: "posted", posted: 1, failed: 0 } });
    expect(rel.body.lms.results).toEqual([{ submissionId: sub.body.id, ok: true, commentPosted: false }]);
    const g = fake.state.g.submissions.find((s) => s.courseWorkId === cw.id && s.userId === "s-1")! as unknown as Record<string, unknown>;
    expect(g).toMatchObject({ assignedGrade: 18, draftGrade: 18, state: "RETURNED" });
    const [row] = await t.ctx.db.select().from(submissions).where(eq(submissions.id, sub.body.id));
    expect(row!.lmsSubmissionId).toBe(g.id);
  });

  it("publish {lms:true} on an unlinked class says so and still publishes", async () => {
    const cid = await newClass("No LMS");
    const a = await call(t, "POST", `/v1/edu/classes/${cid}/assignments`, teacher, { title: "Essay", kind: "essay" });
    const pub = await call(t, "POST", `/v1/edu/assignments/${a.body.id}/publish`, teacher, { lms: true });
    expect(pub.body).toMatchObject({ status: "published", lmsStatus: "not_linked", lms: null });
    const rel = await call(t, "POST", `/v1/edu/assignments/${a.body.id}/release`, teacher, { lms: true });
    expect(rel.body).toMatchObject({ released: [], lmsStatus: "not_linked" });
  });
});

describe("Canvas: sync everything, bulk grade passback", () => {
  let classId: string;
  beforeAll(async () => {
    fake.reset();
    await signup(t, { email: "ethan.brown@school.test" }); // Canvas hides his email; login_id is the address
    classId = await newClass("Algebra P3 (Canvas)");
    await call(t, "POST", `/v1/edu/classes/${classId}/lms/link`, teacher, { provider: "canvas", courseId: "101" });
  });

  it("roster + coursework + submissions in one call, then a no-op re-sync", async () => {
    const r = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["roster", "coursework", "submissions"] });
    expect(r.status).toBe(200);
    expect(r.body.runs.map((x: { kind: string; status: string }) => `${x.kind}:${x.status}`)).toEqual(["roster:done", "coursework:done", "submissions:done"]);
    // ava, liam, noah (signed up earlier) and ethan have accounts.
    expect(r.body.runs[0].counts).toMatchObject({ total: 6, added: 4, rosterOnly: 2 });
    expect(r.body.runs[1].counts).toMatchObject({ imported: 1 });
    expect(r.body.runs[2].counts).toMatchObject({ imported: 6 });
    const [a] = await t.ctx.db.select().from(assignments).where(eq(assignments.classId, classId));
    expect(a).toMatchObject({ title: "Quadratics quiz", points: 20, instructionsMd: "Solve problems 1-6. Show your work.", lms: { provider: "canvas", assignmentId: "301", passback: true, origin: "lms" } });
    const rows = await subsOf(a!.id);
    expect(rows).toHaveLength(6);
    expect(rows.every((s) => s.source === "canvas" && s.pages.length >= 1)).toBe(true);
    expect(rows.find((s) => s.lmsSubmissionId === "206")!.studentId).not.toBeNull(); // Ethan, matched by login_id
    const again = await call(t, "POST", `/v1/edu/classes/${classId}/lms/sync`, teacher, { kinds: ["roster", "coursework", "submissions"] });
    expect(again.body.runs[0].counts).toMatchObject({ matched: 4, rosterOnly: 2 });
    expect(again.body.runs[1].counts).toEqual({ total: 1, unchanged: 1 });
    expect(again.body.runs[2].counts).toMatchObject({ unchanged: 6 });
    expect(await subsOf(a!.id)).toHaveLength(6);
    expect((await runsOf(classId)).filter((x) => x.status === "done")).toHaveLength(6);
  });

  it("release {lms:true} posts every grade with a feedback comment in one bulk update", async () => {
    const [a] = await t.ctx.db.select().from(assignments).where(eq(assignments.classId, classId));
    const rows = await subsOf(a!.id);
    await review(rows.map((s) => s.id), 15, "Check the sign in step 2.");
    fake.requests.length = 0;
    const rel = await call(t, "POST", `/v1/edu/assignments/${a!.id}/release`, teacher, { lms: true });
    expect(rel.status).toBe(200);
    expect(rel.body.released).toHaveLength(6);
    expect(rel.body).toMatchObject({ lmsStatus: "posted", lms: { provider: "canvas", status: "posted", posted: 6, failed: 0 } });
    expect(rel.body.lms.results.every((x: { ok: boolean; commentPosted: boolean }) => x.ok && x.commentPosted)).toBe(true);
    expect(fake.requests.filter((r) => r.path.includes("/update_grades"))).toHaveLength(1);
    expect(fake.requests.filter((r) => r.path.includes("/progress/")).length).toBeGreaterThanOrEqual(2);
    const graded = fake.state.c.submissions.filter((s) => s.assignment_id === 301);
    expect(graded.every((s) => s.score === 15 && s.workflow_state === "graded")).toBe(true);
    const comment = graded[0]!.submission_comments[0]!.comment as string;
    expect(comment).toContain("(15/20): Check the sign in step 2.");
    expect(comment).toContain(`Full feedback in Vixi AI: https://www.test/app/learn/assignments/${a!.id}`);
  });

  it("publish {lms:true} creates a Canvas assignment", async () => {
    const created = await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, teacher, { title: "Exit ticket", kind: "written", points: 5 });
    const pub = await call(t, "POST", `/v1/edu/assignments/${created.body.id}/publish`, teacher, { lms: true });
    expect(pub.body).toMatchObject({ lmsStatus: "created", lms: { provider: "canvas", passback: true } });
    const ca = fake.state.c.assignments.find((x) => String(x.id) === pub.body.lms.id)!;
    expect(ca).toMatchObject({ name: "Exit ticket", points_possible: 5, course_id: 101 });
    const [row] = await t.ctx.db.select().from(assignments).where(and(eq(assignments.id, created.body.id)));
    expect(row!.lms).toMatchObject({ assignmentId: String(ca.id), origin: "tavix" });
  });
});

describe("LMS error mapping", () => {
  it("maps adapter errors to API errors", async () => {
    const { lmsHttpError } = await import("../src/services/edu/lms");
    const { LmsError, LmsNotConnected, LmsPassbackNotAllowed } = await import("../src/services/lms");
    expect(lmsHttpError(new LmsNotConnected("classroom", ["drive.readonly"]))).toMatchObject({ status: 409, code: "lms_missing_scopes", details: { missingScopes: ["drive.readonly"] } });
    expect(lmsHttpError(new LmsNotConnected("canvas"))).toMatchObject({ status: 409, code: "lms_not_connected" });
    expect(lmsHttpError(new LmsPassbackNotAllowed())).toMatchObject({ status: 409, code: "lms_passback_not_allowed" });
    expect(lmsHttpError(new LmsError("canvas", "auth", "401"))).toMatchObject({ status: 409, code: "reauth_required" });
    expect(lmsHttpError(new LmsError("canvas", "upstream", "boom"))).toMatchObject({ status: 502, code: "upstream_error" });
  });
});
