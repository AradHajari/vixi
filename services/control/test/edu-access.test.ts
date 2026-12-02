// Access matrix (docs/education/ACCESS.md): one school (owner, org admin, school_admin, teacher of class A, TA on
// class A, student in A, student in B only, a verified guardian of the class-A student) plus individuals with no org
// (one owns a personal class). Every actor × representative route of each group, read and write, against the status
// code the API returns. Writes send a body that fails validation where possible: 400 means "got past the access
// checks" without changing anything; 401/403/404 mean refused. Content checks (what a student sees) follow the table.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OrgCurrent } from "@hermes/protocol";
import { memberships, questionGrades, submissions, users } from "../src/db/schema";
import { ensurePersonalSpace } from "../src/lib/org";
import { call, makeEduApp, type EduTestApp, type User } from "./edu-helpers";
import { instanceToken, instHeaders, signup } from "./helpers";

const ACTORS = ["anon", "outsider", "solo", "guardian", "studentB", "studentA", "owner", "orgAdmin", "schoolAdmin", "ta", "teacher"] as const;
type Actor = (typeof ACTORS)[number];
/** null = not asserted for that actor (e.g. a destructive call already made by an earlier actor). */
type Want = Record<Actor, number | null>;

let t: EduTestApp;
let orgId: string;
const U = {} as Record<Exclude<Actor, "anon">, User>;
const uid = (a: Exclude<Actor, "anon">) => U[a].auth.user.id;
const F = {} as Record<string, string>;

/** Every signed-in actor gets `code`, signed-out 401, then overrides. */
const all = (code: number, o: Partial<Want> = {}): Want => ({ ...(Object.fromEntries(ACTORS.map((a) => [a, a === "anon" ? 401 : code])) as Want), ...o });
/** Class A objects: non-members 404; members per the overrides. */
const inA = (o: { teacher: number | null; ta: number | null; studentA: number | null }) => all(404, o);
const members = (code: number) => inA({ teacher: code, ta: code, studentA: code });
const staff = (code: number, student = 403) => inA({ teacher: code, ta: code, studentA: student });
const teacherOnly = (code: number) => inA({ teacher: code, ta: 403, studentA: 403 });
const schoolAdmins = (code: number) => all(403, { owner: code, orgAdmin: code, schoolAdmin: code });

type M = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
interface Row { group: string; method: M; path: string; url: () => string; body?: () => unknown; want: Want }
const r = (group: string, method: M, path: string, url: () => string, want: Want, body?: () => unknown): Row => ({ group, method, path, url, want, body });

const q1 = { id: "q1", kind: "mcq", prompt_md: "Powerhouse of the cell?", points: 1, topic: "Cells", choices: [{ id: "a", md: "Nucleus" }, { id: "b", md: "Mitochondria" }], answer: "b" };

const ROWS: Row[] = [
  // ── study objects ──
  r("study", "GET", "/edu/sets", () => "/v1/edu/sets", all(200)),
  r("study", "POST", "/edu/sets (personal)", () => "/v1/edu/sets", all(201, { guardian: 403 }), () => ({ title: "Mine" })),
  r("study", "POST", "/edu/sets (class A)", () => "/v1/edu/sets", { ...staff(201), guardian: 403 }, () => ({ title: "Class set", classId: F.classA })),
  r("study", "GET", "/edu/sets/:classSet", () => `/v1/edu/sets/${F.classSet}`, members(200)),
  r("study", "GET", "/edu/sets/:personalSet", () => `/v1/edu/sets/${F.soloSet}`, all(404, { solo: 200 })),
  r("study", "PATCH", "/edu/sets/:classSet", () => `/v1/edu/sets/${F.classSet}`, staff(400, 404), () => ({ title: "" })),
  r("study", "GET", "/edu/notes/:classNotes", () => `/v1/edu/notes/${F.classNotes}`, members(200)),
  r("study", "PATCH", "/edu/notes/:classNotes", () => `/v1/edu/notes/${F.classNotes}`, staff(400, 404), () => ({ title: "" })),
  r("study", "POST", "/edu/decks (class A)", () => "/v1/edu/decks", { ...staff(201), guardian: 403 }, () => ({ title: "Deck", classId: F.classA })),
  r("study", "GET", "/edu/decks/:classDeck", () => `/v1/edu/decks/${F.classDeck}`, members(200)),
  r("study", "PUT", "/edu/decks/:classDeck/cards", () => `/v1/edu/decks/${F.classDeck}/cards`, staff(400, 404), () => ({ cards: "x" })),
  r("study", "GET", "/edu/review/due?deckId=classDeck", () => `/v1/edu/review/due?deckId=${F.classDeck}`, members(200)),
  r("study", "POST", "/edu/review (class card)", () => "/v1/edu/review", members(200), () => ({ cardId: F.classCard, rating: 3 })),
  r("study", "POST", "/edu/quizzes (class A)", () => "/v1/edu/quizzes", { ...staff(201), guardian: 403 }, () => ({ title: "Q", classId: F.classA, questions: [q1] })),
  r("study", "GET", "/edu/quizzes/:classQuiz", () => `/v1/edu/quizzes/${F.classQuiz}`, members(200)),
  r("study", "GET", "/edu/quizzes/:draftAssignmentQuiz", () => `/v1/edu/quizzes/${F.draftQuiz}`, staff(200, 404)),
  r("study", "PATCH", "/edu/quizzes/:classQuiz", () => `/v1/edu/quizzes/${F.classQuiz}`, staff(400, 404), () => ({ questions: "x" })),
  r("study", "POST", "/edu/quizzes/:classQuiz/attempts", () => `/v1/edu/quizzes/${F.classQuiz}/attempts`, members(201), () => ({})),
  r("study", "GET", "/edu/attempts/:studentA's", () => `/v1/edu/attempts/${F.attempt}`, members(200)),
  r("study", "POST", "/edu/attempts/:studentA's/answer", () => `/v1/edu/attempts/${F.attempt}/answer`, staff(403, 200), () => ({ questionId: "q1", response: "b" })),
  r("study", "GET", "/edu/plans/:teacherPlan", () => `/v1/edu/plans/${F.teacherPlan}`, inA({ teacher: 200, ta: 404, studentA: 404 })),
  r("study", "GET", "/edu/plans/:studentPlan", () => `/v1/edu/plans/${F.studentPlan}`, inA({ teacher: 404, ta: 404, studentA: 200 })),
  r("study", "GET", "/edu/mastery?classId=A", () => `/v1/edu/mastery?classId=${F.classA}`, members(200)),
  r("study", "GET", "/edu/home", () => "/v1/edu/home", all(200)),

  // ── classes ──
  r("classes", "GET", "/edu/classes", () => "/v1/edu/classes", all(200)),
  r("classes", "POST", "/edu/classes", () => "/v1/edu/classes", all(201, { guardian: 403, studentA: 403, studentB: 403 }), () => ({ name: "New class" })),
  r("classes", "GET", "/edu/classes/:A", () => `/v1/edu/classes/${F.classA}`, members(200)),
  r("classes", "GET", "/edu/classes/:B", () => `/v1/edu/classes/${F.classB}`, all(404, { studentB: 200, schoolAdmin: 200 })),
  r("classes", "GET", "/edu/classes/:personal", () => `/v1/edu/classes/${F.personal}`, all(404, { solo: 200 })),
  r("classes", "PATCH", "/edu/classes/:A", () => `/v1/edu/classes/${F.classA}`, teacherOnly(400), () => ({ name: "" })),
  r("classes", "DELETE", "/edu/classes/:A (owner case in its own test)", () => `/v1/edu/classes/${F.classA}`, inA({ teacher: null, ta: 403, studentA: 403 })),
  r("classes", "POST", "/edu/classes/:A/join-code/rotate", () => `/v1/edu/classes/${F.classA}/join-code/rotate`, teacherOnly(200), () => ({})),
  r("classes", "POST", "/edu/join (unknown code)", () => "/v1/edu/join", all(404, { guardian: 403 }), () => ({ code: "ZZZZZZZZ" })),
  r("classes", "GET", "/edu/classes/:A/members", () => `/v1/edu/classes/${F.classA}/members`, staff(200)),
  r("classes", "POST", "/edu/classes/:A/invites", () => `/v1/edu/classes/${F.classA}/invites`, teacherOnly(400), () => ({ emails: [] })),
  r("classes", "DELETE", "/edu/classes/:A/members/:owner", () => `/v1/edu/classes/${F.classA}/members/${uid("teacher")}`, teacherOnly(409)),
  r("classes", "GET", "/edu/classes/:personal/assignments", () => `/v1/edu/classes/${F.personal}/assignments`, all(404, { solo: 200 })),

  // ── materials ──
  r("materials", "GET", "/edu/classes/:A/materials", () => `/v1/edu/classes/${F.classA}/materials`, members(200)),
  r("materials", "POST", "/edu/classes/:A/materials", () => `/v1/edu/classes/${F.classA}/materials`, staff(400), () => ({ title: "" })),
  r("materials", "PATCH", "/edu/materials/:id", () => `/v1/edu/materials/${F.material}`, staff(400), () => ({ title: "" })),

  // ── assignments ──
  r("assignments", "GET", "/edu/classes/:A/assignments", () => `/v1/edu/classes/${F.classA}/assignments`, members(200)),
  r("assignments", "POST", "/edu/classes/:A/assignments", () => `/v1/edu/classes/${F.classA}/assignments`, staff(400), () => ({ title: "" })),
  r("assignments", "GET", "/edu/assignments/:published", () => `/v1/edu/assignments/${F.a1}`, members(200)),
  r("assignments", "GET", "/edu/assignments/:draft", () => `/v1/edu/assignments/${F.draft}`, staff(200, 404)),
  r("assignments", "PATCH", "/edu/assignments/:published", () => `/v1/edu/assignments/${F.a1}`, staff(400), () => ({ title: "" })),
  r("assignments", "PATCH", "/edu/assignments/:draft", () => `/v1/edu/assignments/${F.draft}`, staff(400, 404), () => ({ title: "" })),
  r("assignments", "POST", "/edu/assignments/:id/publish", () => `/v1/edu/assignments/${F.a1}/publish`, staff(400), () => ({ lms: "x" })),
  r("assignments", "DELETE", "/edu/assignments/:draft (TA deletes)", () => `/v1/edu/assignments/${F.doomed}`, { ...staff(204, 404), teacher: null }),
  r("assignments", "GET", "/edu/assignments/:id/template.pdf", () => `/v1/edu/assignments/${F.a1}/template.pdf`, members(200)),

  // ── rubric ──
  r("rubric", "GET", "/edu/assignments/:a1/rubric (student's work not released)", () => `/v1/edu/assignments/${F.a1}/rubric`, staff(200, 403)),
  r("rubric", "GET", "/edu/assignments/:a2/rubric (student's work released)", () => `/v1/edu/assignments/${F.a2}/rubric`, members(200)),
  r("rubric", "PUT", "/edu/assignments/:id/rubric", () => `/v1/edu/assignments/${F.a1}/rubric`, staff(400), () => ({ items: "x" })),
  r("rubric", "PATCH", "/edu/rubric-items/:id", () => `/v1/edu/rubric-items/${F.rubricItem}`, staff(400), () => ({ label: "" })),

  // ── submissions ──
  r("submissions", "GET", "/edu/assignments/:id/submissions (grid)", () => `/v1/edu/assignments/${F.a1}/submissions`, staff(200)),
  r("submissions", "POST", "/edu/assignments/:id/submissions", () => `/v1/edu/assignments/${F.a1}/submissions`, inA({ teacher: 403, ta: 403, studentA: 400 }), () => ({})),
  r("submissions", "POST", "/edu/assignments/:id/bulk", () => `/v1/edu/assignments/${F.a1}/bulk`, staff(400), () => ({})),
  r("submissions", "POST", "/edu/assignments/:id/bulk/confirm", () => `/v1/edu/assignments/${F.a1}/bulk/confirm`, staff(400), () => ({})),

  // ── grading ──
  r("grading", "POST", "/edu/assignments/:id/grade", () => `/v1/edu/assignments/${F.a1}/grade`, staff(202), () => ({ submissionIds: [] })),
  r("grading", "GET", "/edu/grading-jobs/:id", () => `/v1/edu/grading-jobs/${F.job}`, staff(200, 404)),
  r("grading", "PATCH", "/edu/question-grades/:id", () => `/v1/edu/question-grades/${F.grade}`, staff(400, 404), () => ({ status: "nope" })),
  r("grading", "POST", "/edu/question-grades/:id/regrade", () => `/v1/edu/question-grades/${F.grade}/regrade`, staff(202, 404), () => ({})),
  r("grading", "POST", "/edu/assignments/:id/release", () => `/v1/edu/assignments/${F.a1}/release`, staff(400), () => ({ submissionIds: "x" })),

  // ── student views and regrades ──
  r("student views", "GET", "/edu/submissions/:studentA's", () => `/v1/edu/submissions/${F.subA}`, members(200)),
  r("student views", "POST", "/edu/submissions/:id/regrade-requests", () => `/v1/edu/submissions/${F.subA2}/regrade-requests`, inA({ teacher: 404, ta: 404, studentA: 400 }), () => ({ questionId: "q1", message: "" })),
  r("student views", "GET", "/edu/classes/:A/regrade-requests", () => `/v1/edu/classes/${F.classA}/regrade-requests`, staff(200)),
  r("student views", "PATCH", "/edu/regrade-requests/:id", () => `/v1/edu/regrade-requests/${F.regrade}`, staff(400, 404), () => ({ status: "nope" })),

  // ── insights / practice ──
  r("insights", "GET", "/edu/classes/:A/insights", () => `/v1/edu/classes/${F.classA}/insights`, staff(200)),
  r("insights", "POST", "/edu/classes/:A/practice", () => `/v1/edu/classes/${F.classA}/practice`, staff(400), () => ({ topicKeys: [] })),

  // ── capture ──
  r("capture", "POST", "/capture {submission}", () => "/v1/capture", inA({ teacher: 404, ta: 404, studentA: 201 }), () => ({ target: { kind: "submission", id: F.a1 } })),
  r("capture", "POST", "/capture {bulk}", () => "/v1/capture", staff(201, 404), () => ({ target: { kind: "bulk", id: F.a1 } })),
  r("capture", "POST", "/capture {study_set: class set}", () => "/v1/capture", staff(201, 404), () => ({ target: { kind: "study_set", id: F.classSet } })),
  r("capture", "GET", "/capture/:studentA's", () => `/v1/capture/${F.capture}`, all(404, { studentA: 200 })),
  r("capture", "GET", "/capture/t/:unknownToken (public)", () => `/v1/capture/t/${"x".repeat(43)}`, all(404, { anon: 404 })),

  // ── LMS ──
  r("lms", "GET", "/edu/lms/status", () => "/v1/edu/lms/status", all(200)),
  r("lms", "POST", "/edu/classes/:A/lms/link", () => `/v1/edu/classes/${F.classA}/lms/link`, teacherOnly(400), () => ({ provider: "moodle" })),
  r("lms", "POST", "/edu/classes/:A/lms/sync", () => `/v1/edu/classes/${F.classA}/lms/sync`, teacherOnly(400), () => ({ kinds: ["grades"] })),
  r("lms", "GET", "/edu/classes/:A/lms/roster", () => `/v1/edu/classes/${F.classA}/lms/roster`, staff(200)),

  // ── school console ──
  r("school", "GET", "/edu/school", () => "/v1/edu/school", schoolAdmins(200)),
  r("school", "PATCH", "/edu/school/policy", () => "/v1/edu/school/policy", schoolAdmins(400), () => ({ contentFilter: "x" })),
  r("school", "GET", "/edu/school/classes", () => "/v1/edu/school/classes", schoolAdmins(200)),
  r("school", "GET", "/edu/school/teachers", () => "/v1/edu/school/teachers", schoolAdmins(200)),
  r("school", "GET", "/edu/school/students", () => "/v1/edu/school/students", schoolAdmins(200)),
  r("school", "PATCH", "/edu/school/students/:id", () => `/v1/edu/school/students/${uid("studentA")}`, schoolAdmins(400), () => ({ under13: "x" })),
  r("school", "GET", "/edu/school/audit", () => "/v1/edu/school/audit", schoolAdmins(200)),
  r("school", "GET", "/edu/school/export", () => "/v1/edu/school/export", schoolAdmins(200)),
  r("school", "GET", "/edu/school/guardians", () => "/v1/edu/school/guardians", schoolAdmins(200)),
  r("school", "POST", "/edu/school/guardians", () => "/v1/edu/school/guardians", schoolAdmins(400), () => ({ email: "bad" })),
  r("school", "GET", "/edu/school/guardians/:id/digest", () => `/v1/edu/school/guardians/${F.link}/digest`, schoolAdmins(200)),

  // ── guardians ──
  r("guardians", "GET", "/edu/guardian/summary", () => "/v1/edu/guardian/summary", all(200)),
  r("guardians", "POST", "/edu/guardians/verify (bad token)", () => "/v1/edu/guardians/verify", all(404), () => ({ token: "x".repeat(20) })),

  // ── profile ──
  r("profile", "GET", "/edu/profile", () => "/v1/edu/profile", all(200)),
  r("profile", "PATCH", "/edu/profile", () => "/v1/edu/profile", all(400), () => ({ role: "bogus" })),

  // ── exports ──
  r("exports", "GET", "/edu/export/deck/:classDeck", () => `/v1/edu/export/deck/${F.classDeck}?format=md`, members(200)),
  r("exports", "GET", "/edu/export/notes/:classNotes", () => `/v1/edu/export/notes/${F.classNotes}?format=md`, members(200)),
  r("exports", "GET", "/edu/export/quiz/:draftAssignmentQuiz", () => `/v1/edu/export/quiz/${F.draftQuiz}?format=md`, staff(200, 404)),
  r("exports", "GET", "/edu/export/feedback/:unreleased", () => `/v1/edu/export/feedback/${F.subA}?format=md`, staff(200, 403)),
  r("exports", "GET", "/edu/export/feedback/:released", () => `/v1/edu/export/feedback/${F.subA2}?format=md`, members(200)),
  r("exports", "GET", "/edu/export/grades/:assignment", () => `/v1/edu/export/grades/${F.a1}?format=csv`, staff(200, 404)),

  // ── personal grading batches (§2.9): the creator (solo) only; everyone else 404, whatever their school role ──
  r("batches", "POST", "/edu/assignments (personal batch)", () => "/v1/edu/assignments", all(201, { guardian: 403 }), () => ({ title: "Stack", kind: "written" })),
  r("batches", "GET", "/edu/assignments?personal=1", () => "/v1/edu/assignments?personal=1", all(200)),
  r("batches", "GET", "/edu/assignments/:batch", () => `/v1/edu/assignments/${F.batch}`, all(404, { solo: 200 })),
  r("batches", "PATCH", "/edu/assignments/:batch", () => `/v1/edu/assignments/${F.batch}`, all(404, { solo: 400 }), () => ({ title: "" })),
  r("batches", "PUT", "/edu/assignments/:batch/rubric", () => `/v1/edu/assignments/${F.batch}/rubric`, all(404, { solo: 400 }), () => ({ items: "x" })),
  r("batches", "POST", "/edu/assignments/:batch/bulk", () => `/v1/edu/assignments/${F.batch}/bulk`, all(404, { solo: 400 }), () => ({})),
  r("batches", "GET", "/edu/assignments/:batch/submissions", () => `/v1/edu/assignments/${F.batch}/submissions`, all(404, { solo: 200 })),
  r("batches", "GET", "/edu/assignments/:batch/summary", () => `/v1/edu/assignments/${F.batch}/summary`, all(404, { solo: 200 })),
  r("batches", "GET", "/edu/assignments/:batch/grades.csv", () => `/v1/edu/assignments/${F.batch}/grades.csv`, all(404, { solo: 200 })),
  r("batches", "GET", "/edu/assignments/:batch/feedback.pdf", () => `/v1/edu/assignments/${F.batch}/feedback.pdf`, all(404, { solo: 200 })),
  r("batches", "GET", "/edu/submissions/:batchSub/feedback.pdf", () => `/v1/edu/submissions/${F.batchSub}/feedback.pdf`, all(404, { solo: 200 })),
  r("batches", "GET", "/edu/submissions/:batchSub", () => `/v1/edu/submissions/${F.batchSub}`, all(404, { solo: 200 })),
  r("batches", "POST", "/edu/assignments/:batch/release (no student accounts)", () => `/v1/edu/assignments/${F.batch}/release`, all(404, { solo: 409 }), () => ({})),
  r("batches", "POST", "/edu/assignments/:batch/passback (not from an LMS)", () => `/v1/edu/assignments/${F.batch}/passback`, all(404, { solo: 409 }), () => ({})),
];

/**
 * EDU_CLASSES_ENABLED off (the v1 default): classes are Vixi AI for schools. School members (sales-provisioned org)
 * still create classes and a school's classes stay joinable; personal classes and self-serve school orgs are
 * 403 schools_only. Membership checks still come first (a non-member gets 404, so a class's existence never leaks).
 */
const FLAG_OFF: Row[] = [
  r("classes off", "POST", "/edu/classes", () => "/v1/edu/classes", all(201, { outsider: 403, solo: 403, guardian: 403, studentA: 403, studentB: 403 }), () => ({ name: "New class" })),
  r("classes off", "POST", "/edu/join (personal class code)", () => "/v1/edu/join", all(403), () => ({ code: F.joinPersonal })),
  r("classes off", "POST", "/edu/classes/:A/invites", () => `/v1/edu/classes/${F.classA}/invites`, teacherOnly(400), () => ({ emails: [] })),
  r("classes off", "POST", "/edu/classes/:personal/invites", () => `/v1/edu/classes/${F.personal}/invites`, all(404, { solo: 403 }), () => ({ emails: ["x@access.test"] })),
  r("classes off", "POST", "/edu/classes/:A/join-code/rotate", () => `/v1/edu/classes/${F.classA}/join-code/rotate`, teacherOnly(200), () => ({})),
  r("classes off", "POST", "/edu/classes/:personal/join-code/rotate", () => `/v1/edu/classes/${F.personal}/join-code/rotate`, all(404, { solo: 403 }), () => ({})),
  r("classes off", "POST", "/orgs {kind: school}", () => "/v1/orgs", all(403), () => ({ name: "Another School", kind: "school" })),
  // Existing (provisioned) classes keep working.
  r("classes off", "GET", "/edu/classes/:A", () => `/v1/edu/classes/${F.classA}`, members(200)),
  r("classes off", "GET", "/edu/assignments/:id/submissions (grid)", () => `/v1/edu/assignments/${F.a1}/submissions`, staff(200)),
];

async function member(role: "owner" | "admin" | "school_admin" | "teacher" | "student", email: string, name: string) {
  const u = await signup(t, { email });
  await t.ctx.db.insert(memberships).values({ orgId, userId: u.auth.user.id, role, status: "active" });
  await t.ctx.db.update(users).set({ orgId, name }).where(eq(users.id, u.auth.user.id));
  await ensurePersonalSpace(t.ctx.db, orgId, { id: u.auth.user.id, name });
  return u;
}
async function ok(p: Promise<{ status: number; body: any }>, status = 201) {
  const res = await p;
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

beforeAll(async () => {
  t = await makeEduApp({ env: { EDU_CLASSES_ENABLED: "1" } }); // classes are sales-provisioned: on for the class/school setup
  U.owner = await signup(t, { email: "principal@access.test" });
  orgId = ((await ok(call(t, "POST", "/v1/orgs", U.owner, { name: "Access High", kind: "school" }))) as OrgCurrent).org.id;
  U.orgAdmin = await member("admin", "it@access.test", "Ida Admin");
  U.schoolAdmin = await member("school_admin", "office@access.test", "Sol Admin");
  U.teacher = await member("teacher", "teach@access.test", "Tess Teacher");
  U.ta = await member("teacher", "ta@access.test", "Tom Assistant");
  U.studentA = await member("student", "ann@access.test", "Ann Student");
  U.studentB = await member("student", "bob@access.test", "Bob Student");
  U.outsider = await signup(t, { email: "nobody@else.test" });
  U.solo = await signup(t, { email: "tutor@else.test" });
  // Per-route rate limits key on the client IP; give each actor its own (trustProxy) so the matrix measures access, not 429s.
  Object.values(U).forEach((u, i) => { (u.headers as Record<string, string>)["x-forwarded-for"] = `10.0.${Math.floor(i / 200)}.${(i % 200) + 1}`; });

  const a = await ok(call(t, "POST", "/v1/edu/classes", U.teacher, { name: "Biology A" }));
  F.classA = a.id;
  const b = await ok(call(t, "POST", "/v1/edu/classes", U.schoolAdmin, { name: "Chemistry B" }));
  F.classB = b.id;
  const personal = await ok(call(t, "POST", "/v1/edu/classes", U.solo, { name: "Home tutoring" }));
  F.personal = personal.id;
  F.joinPersonal = personal.joinCode;
  await ok(call(t, "POST", "/v1/edu/join", U.studentA, { code: a.joinCode }), 200);
  await ok(call(t, "POST", "/v1/edu/join", U.studentB, { code: b.joinCode }), 200);
  await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/invites`, U.teacher, { emails: [U.ta.email], role: "ta" }), 200);
  await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/invite/accept`, U.ta), 200);

  // Study objects in class A (teacher-made) and personal ones.
  F.classSet = (await ok(call(t, "POST", "/v1/edu/sets", U.teacher, { title: "Biology A set", classId: F.classA }))).id;
  F.soloSet = (await ok(call(t, "POST", "/v1/edu/sets", U.solo, { title: "Solo set" }))).id;
  const tInst = instHeaders(instanceToken(t, uid("teacher")));
  F.classNotes = (await ok(call(t, "POST", "/internal/edu/notes", tInst, { setId: F.classSet, title: "Cells", depth: "summary", bodyMd: "# Cells" }), 200)).id;
  F.teacherPlan = (await ok(call(t, "POST", "/internal/edu/plans", tInst, { title: "Pacing guide", setId: F.classSet, items: [] }), 200)).id;
  F.studentPlan = (await ok(call(t, "POST", "/internal/edu/plans", instHeaders(instanceToken(t, uid("studentA"))), { title: "My plan", items: [] }), 200)).id;
  F.classDeck = (await ok(call(t, "POST", "/v1/edu/decks", U.teacher, { title: "Organelles", classId: F.classA, setId: F.classSet, cards: [{ front_md: "ATP?", back_md: "Energy" }] }))).id;
  F.classCard = (await ok(call(t, "GET", `/v1/edu/decks/${F.classDeck}`, U.teacher), 200)).cards[0].id;
  F.classQuiz = (await ok(call(t, "POST", "/v1/edu/quizzes", U.teacher, { title: "Cells check", classId: F.classA, setId: F.classSet, questions: [q1] }))).id;
  F.draftQuiz = (await ok(call(t, "POST", "/v1/edu/quizzes", U.teacher, { title: "Unit test (draft)", mode: "test", classId: F.classA, setId: F.classSet, questions: [q1] }))).id;
  await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/assignments`, U.teacher, { title: "Unit test", kind: "quiz", quizId: F.draftQuiz }));
  F.attempt = (await ok(call(t, "POST", `/v1/edu/quizzes/${F.classQuiz}/attempts`, U.studentA, {}))).id;

  // Materials: one published, one not.
  F.material = (await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/materials`, U.teacher, { title: "Syllabus", kind: "url", ref: "https://example.com/syllabus", published: true }))).id;
  await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/materials`, U.teacher, { title: "Answer key", kind: "url", ref: "https://example.com/key", published: false }));

  // Assignments: a1 published (studentA submitted, not released), a2 published (studentA released), a draft, a doomed draft.
  const questions = [{ id: "q1", label: "1", prompt_md: "Name the organelle", points: 3, expected_md: "Mitochondria", topic: "Cells" }];
  F.a1 = (await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/assignments`, U.teacher, { title: "Worksheet 1", kind: "written", questions }))).id;
  F.a2 = (await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/assignments`, U.teacher, { title: "Worksheet 2", kind: "written", questions }))).id;
  F.draft = (await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/assignments`, U.teacher, { title: "Draft", kind: "written", questions }))).id;
  F.doomed = (await ok(call(t, "POST", `/v1/edu/classes/${F.classA}/assignments`, U.teacher, { title: "Doomed", kind: "written" }))).id;
  for (const x of [F.a1, F.a2]) await ok(call(t, "POST", `/v1/edu/assignments/${x}/publish`, U.teacher, {}), 200);
  F.rubricItem = (await ok(call(t, "PUT", `/v1/edu/assignments/${F.a1}/rubric`, U.teacher, { items: [{ questionId: "q1", label: "Named it", points: 3, kind: "credit" }] }), 200)).items[0].id;
  await ok(call(t, "PUT", `/v1/edu/assignments/${F.a2}/rubric`, U.teacher, { items: [{ questionId: "q1", label: "Named it", points: 3, kind: "credit" }] }), 200);
  F.subA = (await ok(call(t, "POST", `/v1/edu/assignments/${F.a1}/submissions`, U.studentA, { textMd: "Mitochondria" }))).id;
  F.subA2 = (await ok(call(t, "POST", `/v1/edu/assignments/${F.a2}/submissions`, U.studentA, { textMd: "Mitochondria" }))).id;
  const [g] = await t.ctx.db.insert(questionGrades).values({ submissionId: F.subA, questionId: "q1", score: 3, max: 3, status: "ai" }).returning();
  F.grade = g!.id;
  await t.ctx.db.insert(questionGrades).values({ submissionId: F.subA2, questionId: "q1", score: 3, max: 3, status: "approved" });
  await t.ctx.db.update(submissions).set({ status: "released", total: 3 }).where(eq(submissions.id, F.subA2));
  F.regrade = (await ok(call(t, "POST", `/v1/edu/submissions/${F.subA2}/regrade-requests`, U.studentA, { questionId: "q1", message: "Please check" }))).id;
  F.job = (await ok(call(t, "POST", `/v1/edu/assignments/${F.a1}/grade`, U.teacher, { submissionIds: [] }), 202)).id;
  F.capture = (await ok(call(t, "POST", "/v1/capture", U.studentA, { target: { kind: "submission", id: F.a1 } }))).id;
  // A personal grading batch of solo's with one handed-in page set (no student account).
  F.batch = (await ok(call(t, "POST", "/v1/edu/assignments", U.solo, { title: "Essay stack", kind: "essay", questions }))).id;
  F.batchSub = (await t.ctx.db.insert(submissions).values({ assignmentId: F.batch, studentName: "Pat Paper", status: "submitted", source: "upload", textMd: "My essay" }).returning())[0]!.id;

  // Guardian of studentA: summaries on, invite, verify with the emailed token.
  await ok(call(t, "PATCH", "/v1/edu/school/policy", U.schoolAdmin, { guardiansEnabled: true }), 200);
  F.link = (await ok(call(t, "POST", "/v1/edu/school/guardians", U.schoolAdmin, { studentId: uid("studentA"), email: "parent@home.test" }))).id;
  const notice = t.email.notices.find((n) => n.kind === "guardian_invite" && n.to === "parent@home.test")!;
  U.guardian = await signup(t, { email: "parent@home.test" });
  await ok(call(t, "POST", "/v1/edu/guardians/verify", U.guardian, { token: new URL(notice.url!).searchParams.get("token")! }), 200);
});
afterAll(async () => { await t?.close(); });

describe("access matrix", () => {
  for (const row of ROWS) {
    it(`${row.group}: ${row.method} ${row.path}`, async () => {
      const want: Partial<Want> = {}, got: Partial<Want> = {};
      for (const a of ACTORS) {
        const w = row.want[a];
        if (w === null) continue;
        want[a] = w;
        got[a] = (await call(t, row.method, row.url(), a === "anon" ? undefined : U[a], row.body?.())).status;
      }
      expect(got).toEqual(want);
    });
  }
  describe("with EDU_CLASSES_ENABLED off", () => {
    beforeAll(() => { t.ctx.env.EDU_CLASSES_ENABLED = false; });
    afterAll(() => { t.ctx.env.EDU_CLASSES_ENABLED = true; });
    for (const row of FLAG_OFF) {
      it(`${row.group}: ${row.method} ${row.path}`, async () => {
        const want: Partial<Want> = {}, got: Partial<Want> = {};
        for (const a of ACTORS) {
          const w = row.want[a];
          if (w === null) continue;
          want[a] = w;
          got[a] = (await call(t, row.method, row.url(), a === "anon" ? undefined : U[a], row.body?.())).status;
        }
        expect(got).toEqual(want);
      });
    }
  });
  it("covers every actor for every row", () => {
    const cells = ROWS.reduce((n, x) => n + ACTORS.filter((a) => x.want[a] !== null).length, 0);
    expect(cells).toBeGreaterThan(900);
  });
});

describe("what each actor sees", () => {
  it("students get no join code, answer keys, expected answers or unpublished materials", async () => {
    expect((await call(t, "GET", `/v1/edu/classes/${F.classA}`, U.studentA)).body.joinCode).toBeUndefined();
    expect((await call(t, "GET", `/v1/edu/classes/${F.classA}`, U.ta)).body.joinCode).toMatch(/\w+/);
    expect((await call(t, "GET", `/v1/edu/assignments/${F.a1}`, U.studentA)).body.questions[0].expected_md).toBeUndefined();
    expect((await call(t, "GET", `/v1/edu/assignments/${F.a1}`, U.ta)).body.questions[0].expected_md).toBe("Mitochondria");
    expect((await call(t, "GET", `/v1/edu/quizzes/${F.classQuiz}`, U.studentA)).body.questions[0].answer).toBeUndefined();
    expect((await call(t, "GET", `/v1/edu/quizzes/${F.classQuiz}`, U.ta)).body.questions[0].answer).toBe("b");
    const mats = (await call(t, "GET", `/v1/edu/classes/${F.classA}/materials`, U.studentA)).body.map((m: { title: string }) => m.title);
    expect(mats).toEqual(["Syllabus"]);
    expect((await call(t, "GET", `/v1/edu/classes/${F.classA}/materials`, U.ta)).body).toHaveLength(2);
    // unreleased submission: no grades/total for the student, full view for staff
    const mine = await call(t, "GET", `/v1/edu/submissions/${F.subA}`, U.studentA);
    expect(mine.body.grades).toBeUndefined();
    expect(mine.body.total).toBeNull();
    expect((await call(t, "GET", `/v1/edu/submissions/${F.subA}`, U.ta)).body.grades).toHaveLength(1);
  });

  it("a class set shows students neither staff plans nor quizzes of draft assignments", async () => {
    const s = await call(t, "GET", `/v1/edu/sets/${F.classSet}`, U.studentA);
    expect(s.body.plans).toEqual([]);
    expect(s.body.quizzes.map((q: { id: string }) => q.id)).toEqual([F.classQuiz]);
    expect(s.body.quizzes[0].hasKey).toBe(false);
    const tv = await call(t, "GET", `/v1/edu/sets/${F.classSet}`, U.teacher);
    expect(tv.body.plans.map((p: { id: string }) => p.id)).toEqual([F.teacherPlan]);
    expect(tv.body.quizzes.map((q: { id: string }) => q.id).sort()).toEqual([F.classQuiz, F.draftQuiz].sort());
  });

  it("mastery: a student gets their own scope, staff the class aggregate", async () => {
    expect((await call(t, "GET", `/v1/edu/mastery?classId=${F.classA}`, U.studentA)).body.scope).toBe("me");
    expect((await call(t, "GET", `/v1/edu/mastery?classId=${F.classA}`, U.ta)).body.scope).toBe("class");
    // TST-sw0-w-016: a student's personal (non-class) study progress never shows in the teacher's class view
    await t.ctx.db.execute(sql`insert into mastery (user_id, topic_key, score, evidence) values (${U.studentA.auth.user.id}, 'my-private-topic', 0.1, 3) on conflict do nothing`);
    const staff = (await call(t, "GET", `/v1/edu/mastery?classId=${F.classA}`, U.ta)).body.topics as Array<{ topicKey: string }>;
    expect(staff.map((x) => x.topicKey)).not.toContain("my-private-topic");
  });

  it("guardians: summary of their linked student only; can't join a class even with the code", async () => {
    const s = await call(t, "GET", "/v1/edu/guardian/summary", U.guardian);
    expect(s.body).toHaveLength(1);
    expect(s.body[0]).toMatchObject({ studentName: "Ann Student", schoolName: "Access High" });
    for (const a of ["studentA", "studentB", "teacher", "schoolAdmin", "outsider"] as const) expect((await call(t, "GET", "/v1/edu/guardian/summary", U[a])).body).toEqual([]);
    const code = (await call(t, "GET", `/v1/edu/classes/${F.classA}`, U.teacher)).body.joinCode;
    expect((await call(t, "POST", "/v1/edu/join", U.guardian, { code })).status).toBe(403);
    expect((await call(t, "GET", `/v1/edu/classes/${F.classA}`, U.guardian)).status).toBe(404);
    expect((await call(t, "GET", "/v1/edu/sets", U.guardian)).body).toEqual([]);
    expect((await call(t, "GET", "/v1/edu/classes", U.guardian)).body).toEqual([]);
    // the profile is the guardian's own
    expect((await call(t, "PATCH", "/v1/edu/profile", U.guardian, { role: "guardian" })).body.role).toBe("guardian");
    expect((await call(t, "GET", "/v1/edu/profile", U.studentA)).body.role).toBeNull();
  });

  it("school admins see every class in the console, but not inside a class they don't teach", async () => {
    const names = (await call(t, "GET", "/v1/edu/school/classes", U.schoolAdmin)).body.map((c: { name: string }) => c.name);
    expect(names).toContain("Biology A");
    expect(names).not.toContain("Home tutoring");
    expect((await call(t, "GET", `/v1/edu/classes/${F.classA}/assignments`, U.schoolAdmin)).status).toBe(404);
  });

  it("an assignment can't point at someone else's quiz, and a refused one leaves no row behind", async () => {
    const mine = (await call(t, "POST", "/v1/edu/classes", U.solo, { name: "My own class" })).body;
    const r = await call(t, "POST", `/v1/edu/classes/${mine.id}/assignments`, U.solo, { title: "Peek", kind: "quiz", quizId: F.draftQuiz });
    expect(r.status).toBe(404);
    expect((await call(t, "GET", `/v1/edu/classes/${mine.id}/assignments`, U.solo)).body).toEqual([]);
  });

  it("owning a quiz or set doesn't let you put it into someone else's class or set", async () => {
    const quiz = (await call(t, "POST", "/v1/edu/quizzes", U.solo, { title: "Spam", questions: [q1] })).body;
    expect(quiz.id).toBeTruthy();
    expect([403, 404]).toContain((await call(t, "PATCH", `/v1/edu/quizzes/${quiz.id}`, U.solo, { classId: F.classA })).status);
    expect([403, 404]).toContain((await call(t, "PATCH", `/v1/edu/quizzes/${quiz.id}`, U.solo, { setId: F.classSet })).status);
    const inst = instHeaders(instanceToken(t, uid("solo")));
    expect([403, 404]).toContain((await call(t, "POST", "/internal/edu/sets", inst, { id: F.soloSet, classId: F.classA })).status);
    expect([403, 404]).toContain((await call(t, "POST", "/internal/edu/quizzes", inst, { id: quiz.id, setId: F.classSet })).status);
  });

  it("removing members: a student may leave; only the owner deletes a class", async () => {
    expect((await call(t, "DELETE", `/v1/edu/classes/${F.classB}/members/${uid("studentB")}`, U.studentB)).status).toBe(204);
    expect((await call(t, "GET", `/v1/edu/classes/${F.classB}`, U.studentB)).status).toBe(404);
    const c = (await call(t, "POST", "/v1/edu/classes", U.teacher, { name: "Throwaway" })).body;
    await call(t, "POST", `/v1/edu/classes/${c.id}/invites`, U.teacher, { emails: [U.ta.email], role: "ta" });
    await call(t, "POST", `/v1/edu/classes/${c.id}/invite/accept`, U.ta);
    expect((await call(t, "DELETE", `/v1/edu/classes/${c.id}`, U.ta)).status).toBe(403);
    expect((await call(t, "DELETE", `/v1/edu/classes/${c.id}`, U.schoolAdmin)).status).toBe(404);
    expect((await call(t, "DELETE", `/v1/edu/classes/${c.id}`, U.teacher)).status).toBe(204);
  });
});
