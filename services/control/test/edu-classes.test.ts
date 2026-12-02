// L1.4 classes/assignments/rubric/submissions/release/regrade/insights + L1.5 grading worker (fake model).
import { JOIN_CODE_RE } from "@hermes/protocol";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "../src/db/schema";
import { userChannel } from "../src/lib/events";
import type { ChatRequest } from "../src/services/edu/llm";
import { buildTemplatePdf } from "../src/services/edu/pdf";
import { grantPlan, listen, signup } from "./helpers";
import { call, type EduTestApp, FakeChat, jpegWithExif, makeEduApp, until, upload, type User } from "./edu-helpers";

let t: EduTestApp;
let teacher: User, ava: User, ben: User, outsider: User;
let rubricIds: Record<string, string> = {};
let failMode = false;
const ocrNames: string[] = [];

const text = (r: ChatRequest) => r.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "[image]")).join(" "))).join("\n");
const chat = new FakeChat((req) => {
  const s = text(req);
  if (s.includes("handwritten name")) return JSON.stringify({ name: ocrNames.shift() ?? null });
  if (failMode) return "not json at all";
  if (s.includes("Question 1 (3 points)")) return JSON.stringify({ applied_item_ids: [rubricIds.d1], item_anchors: [{ item_id: rubricIds.d1, page: 1, box: [0.2, 0.4, 0.3, 0.05] }, { item_id: rubricIds.d2, page: 1, box: [0.1, 0.1, 0.1, 0.1] }], adjustments: [], feedback_md: "Check the sign on step 2.", confidence: 0.8 });
  if (s.includes("Question 2 (2 points)")) return JSON.stringify({ applied_item_ids: [rubricIds.c1, rubricIds.c2], adjustments: [{ points: 0, reason: "neat", page: 1, box: [0.1, 0.1, 0.2, 0.1] }], feedback_md: "Nice.", confidence: 0.9 });
  return JSON.stringify({ applied_item_ids: [], adjustments: [], feedback_md: "", confidence: 0.5 });
});

async function rename(u: User, name: string) { await t.ctx.db.update(users).set({ name }).where(eq(users.id, u.auth.user.id)); }

beforeAll(async () => {
  t = await makeEduApp({ chat, grader: true, env: { EDU_NAME_READ_CONCURRENCY: "1", EDU_CLASSES_ENABLED: "1" } }); // name reads in page order (fake OCR queue)
  teacher = await signup(t); ava = await signup(t); ben = await signup(t); outsider = await signup(t);
  await grantPlan(t, teacher.auth.user.id, "pro"); // AI grading model per plan: the best model the plan allows
  await rename(teacher, "Ms Rivera"); await rename(ava, "Ava Chen"); await rename(ben, "Benjamin Okafor"); await rename(outsider, "Olga Out");
});
afterAll(async () => { await t?.close(); });

let classId: string, joinCode: string, asgId: string;

describe("classes, join codes, members, materials", () => {
  it("creates a class with an 8-char join code; students join by code", async () => {
    const c = await call(t, "POST", "/v1/edu/classes", teacher, { name: "Algebra 1", subject: "Math", section: "P3", policy: { tutorMode: "socratic", allowFinalAnswers: false } });
    expect(c.status).toBe(201);
    classId = c.body.id; joinCode = c.body.joinCode;
    expect(joinCode).toMatch(JOIN_CODE_RE);
    expect(c.body.policy).toMatchObject({ tutorMode: "socratic", allowFinalAnswers: false, aiGradingRequiresApproval: true });
    expect((await call(t, "GET", `/v1/edu/classes/${classId}`, ava)).status).toBe(404);
    const j = await call(t, "POST", "/v1/edu/join", ava, { code: `${joinCode.slice(0, 4).toLowerCase()}-${joinCode.slice(4)}` });
    expect(j.status).toBe(200);
    expect(j.body.role).toBe("student");
    expect(j.body.joinCode).toBeUndefined();
    await call(t, "POST", "/v1/edu/join", ben, { code: joinCode });
    expect((await call(t, "POST", "/v1/edu/join", outsider, { code: "AAAAAAAA" })).status).toBe(404);
    expect((await call(t, "POST", "/v1/edu/join", outsider, { code: "0OIL1234" })).status).toBe(404);
    const list = await call(t, "GET", "/v1/edu/classes", teacher);
    expect(list.body[0].counts).toMatchObject({ students: 2 });
  });

  it("members: teacher-only list; an invite is enrolled only once the person accepts; removals", async () => {
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/members`, ava)).status).toBe(403);
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/members`, outsider)).status).toBe(404);
    const inv = await call(t, "POST", `/v1/edu/classes/${classId}/invites`, teacher, { emails: [outsider.email.toUpperCase(), "nobody@example.com"], role: "student" });
    expect(inv.body).toMatchObject({ invited: [outsider.auth.user.id], pending: ["nobody@example.com"] });
    // Not in the class yet: no access, not counted; the invite waits for them.
    expect((await call(t, "GET", `/v1/edu/classes/${classId}`, outsider)).status).toBe(404);
    expect((await call(t, "GET", "/v1/edu/classes", outsider)).body).toEqual([]);
    expect((await call(t, "GET", "/v1/edu/invites", outsider)).body).toEqual([{ classId, name: expect.any(String), role: "student" }]);
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/invite/accept`, ben)).status).toBe(404);   // not invited (already a member)
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/invite/accept`, outsider)).body.role).toBe("student");
    expect((await call(t, "GET", `/v1/edu/classes/${classId}`, outsider)).status).toBe(200);
    expect((await call(t, "GET", "/v1/edu/invites", outsider)).body).toEqual([]);
    // An active member is not demoted back to an invite.
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/invites`, teacher, { emails: [outsider.email] })).body.invited).toEqual([]);
    const dee = await signup(t);
    await call(t, "POST", `/v1/edu/classes/${classId}/invites`, teacher, { emails: [dee.email] });
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/invite/decline`, dee)).status).toBe(204);
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/invite/accept`, dee)).status).toBe(404);
    expect((await call(t, "GET", `/v1/edu/classes/${classId}`, dee)).status).toBe(404);
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/invites`, ava, { emails: ["x@example.com"] })).status).toBe(403);
    expect((await call(t, "DELETE", `/v1/edu/classes/${classId}/members/${ben.auth.user.id}`, ava)).status).toBe(403);
    expect((await call(t, "DELETE", `/v1/edu/classes/${classId}/members/${teacher.auth.user.id}`, teacher)).status).toBe(409);
    expect((await call(t, "DELETE", `/v1/edu/classes/${classId}/members/${outsider.auth.user.id}`, outsider)).status).toBe(204); // leave
    const m = await call(t, "GET", `/v1/edu/classes/${classId}/members`, teacher);
    expect(m.body.map((x: { name: string }) => x.name).sort()).toEqual(["Ava Chen", "Benjamin Okafor", "Ms Rivera"]);
  });

  it("rotating the join code invalidates the old one", async () => {
    const r = await call(t, "POST", `/v1/edu/classes/${classId}/join-code/rotate`, teacher);
    expect(r.body.joinCode).toMatch(JOIN_CODE_RE);
    expect(r.body.joinCode).not.toBe(joinCode);
    expect((await call(t, "POST", "/v1/edu/join", outsider, { code: joinCode })).status).toBe(404);
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/join-code/rotate`, ava)).status).toBe(403);
  });

  it("materials: students only see published ones", async () => {
    const m = await call(t, "POST", `/v1/edu/classes/${classId}/materials`, teacher, { title: "Syllabus", kind: "url", ref: "https://school.example/syllabus" });
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/materials`, ava)).body).toEqual([]);
    expect((await call(t, "PATCH", `/v1/edu/materials/${m.body.id}`, ava, { published: true })).status).toBe(403);
    await call(t, "PATCH", `/v1/edu/materials/${m.body.id}`, teacher, { published: true });
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/materials`, ava)).body).toHaveLength(1);
  });
});

describe("assignments, rubric, submissions, grading worker, release", () => {
  let avaSub: string, benSub: string;

  it("draft assignments are invisible to students; publishing creates missing rows and notifies", async () => {
    const a = await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, teacher, {
      title: "Fractions worksheet", kind: "written", dueAt: new Date(t.clock.now() + 86_400_000).toISOString(),
      questions: [
        { id: "q1", label: "1", prompt_md: "Add $1/2 + 1/4$", points: 3, expected_md: "3/4", topic: "Fractions" },
        { id: "q2", label: "2", prompt_md: "Write 0.25 as a fraction", points: 2, expected_md: "1/4", topic: "Decimals" },
      ],
    });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    asgId = a.body.id;
    expect(a.body.points).toBe(5);
    expect((await call(t, "GET", `/v1/edu/assignments/${asgId}`, ava)).status).toBe(404);
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/assignments`, ava)).body).toEqual([]);
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, ava, { title: "x", kind: "written" })).status).toBe(403);
    const sub = await listen([userChannel(ava.auth.user.id)]);
    const p = await call(t, "POST", `/v1/edu/assignments/${asgId}/publish`, teacher, { lms: true });
    expect(p.body).toMatchObject({ status: "published", lmsStatus: "not_linked" });
    await sub.waitFor((m) => m.message.includes('"assigned"'));
    sub.close();
    const g = await call(t, "GET", `/v1/edu/assignments/${asgId}`, ava);
    expect(g.body.questions[0].expected_md).toBeUndefined();
    const subs = await call(t, "GET", `/v1/edu/assignments/${asgId}/submissions`, teacher);
    expect(subs.body.submissions.map((s: { status: string }) => s.status)).toEqual(["missing", "missing"]);
    expect((await call(t, "GET", `/v1/edu/assignments/${asgId}/submissions`, ava)).status).toBe(403);
  });

  it("rubric is teacher-only", async () => {
    const r = await call(t, "PUT", `/v1/edu/assignments/${asgId}/rubric`, teacher, { items: [
      { questionId: "q1", label: "Sign error", points: -1, kind: "deduction" },
      { questionId: "q1", label: "Wrong method", points: -2, kind: "deduction" },
      { questionId: "q2", label: "Set up", points: 1, kind: "credit" },
      { questionId: "q2", label: "Correct answer", points: 1, kind: "credit" },
    ] });
    expect(r.status).toBe(200);
    rubricIds = { d1: r.body.items[0].id, d2: r.body.items[1].id, c1: r.body.items[2].id, c2: r.body.items[3].id };
    expect((await call(t, "GET", `/v1/edu/assignments/${asgId}/rubric`, ava)).status).toBe(403);
    expect((await call(t, "PUT", `/v1/edu/assignments/${asgId}/rubric`, teacher, { items: [{ questionId: "zz", label: "x", points: 1, kind: "credit" }] })).status).toBe(400);
  });

  it("students submit photos they own (or text); others' blobs are refused", async () => {
    const img = await upload(t, "/v1/blobs", ava.headers, await jpegWithExif());
    expect(img.status).toBe(201);
    const s = await call(t, "POST", `/v1/edu/assignments/${asgId}/submissions`, ava, { pages: [{ blob: img.body.key, questionIds: [] }] });
    expect(s.status).toBe(201);
    avaSub = s.body.id;
    expect(s.body).toMatchObject({ status: "submitted", source: "tavix", late: false, total: null });
    expect((await call(t, "POST", `/v1/edu/assignments/${asgId}/submissions`, ben, { pages: [{ blob: img.body.key }] })).status).toBe(404);
    const b = await call(t, "POST", `/v1/edu/assignments/${asgId}/submissions`, ben, { textMd: "1) 3/4  2) 1/4" });
    benSub = b.body.id;
    expect((await call(t, "POST", `/v1/edu/assignments/${asgId}/submissions`, teacher, { textMd: "x" })).status).toBe(403);
    expect((await call(t, "POST", `/v1/edu/assignments/${asgId}/submissions`, ben, {})).status).toBe(400);
    // The class teacher can open the student's page image; another student cannot.
    expect((await t.app.inject({ method: "GET", url: `/v1/blobs/${img.body.key}`, headers: teacher.headers })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: `/v1/blobs/${img.body.key}`, headers: ben.headers })).statusCode).toBe(404);
  });

  it("grading job: one model call per submission × question, progress events, scores from the rubric", async () => {
    expect((await call(t, "POST", `/v1/edu/assignments/${asgId}/grade`, ava, {})).status).toBe(403);
    const sub = await listen([userChannel(teacher.auth.user.id)]);
    const j = await call(t, "POST", `/v1/edu/assignments/${asgId}/grade`, teacher, {});
    expect(j.status).toBe(202);
    expect(j.body).toMatchObject({ status: "queued", total: 4 });
    await until(async () => (await call(t, "GET", `/v1/edu/grading-jobs/${j.body.id}`, teacher)).body.status === "done");
    const done = await call(t, "GET", `/v1/edu/grading-jobs/${j.body.id}`, teacher);
    expect(done.body).toMatchObject({ total: 4, done: 4, failed: 0 });
    await sub.waitFor((m) => m.message.includes('"grading"') && m.message.includes('"done"'));
    expect(sub.messages.filter((m) => m.message.includes('"grading"')).length).toBeGreaterThanOrEqual(5);
    sub.close();
    const gradeCalls = chat.calls.filter((c) => c.req.json && text(c.req).includes("Rubric items"));
    expect(gradeCalls).toHaveLength(4);
    expect(gradeCalls.every((c) => c.userId === teacher.auth.user.id && c.req.model === "gemini-4-neon")).toBe(true); // the best model Pro's allow-list has (TST-billing-009)
    const withImage = gradeCalls.filter((c) => JSON.stringify(c.req.messages).includes("data:image/jpeg;base64,"));
    expect(withImage).toHaveLength(2); // Ava's two questions carry her page
    const s = await call(t, "GET", `/v1/edu/submissions/${avaSub}`, teacher);
    expect(s.body.status).toBe("graded");
    expect(s.body.total).toBe(4); // q1: 3-1, q2: 0+1+1
    const q1 = s.body.grades.find((g: { questionId: string }) => g.questionId === "q1");
    expect(q1).toMatchObject({ score: 2, max: 3, status: "ai", appliedItems: [rubricIds.d1], aiConfidence: 0.8 });
    expect(q1.anchors).toEqual([{ itemId: rubricIds.d1, page: 1, box: [0.2, 0.4, 0.3, 0.05] }]); // d2 not applied: no pin
    expect(gradeCalls.some((c) => text(c.req).includes("item_anchors"))).toBe(true);
    expect((await call(t, "GET", `/v1/edu/grading-jobs/${j.body.id}`, ava)).status).toBe(404);
  });

  it("students can't see unreleased grades; release needs teacher approval of every grade", async () => {
    const s = await call(t, "GET", `/v1/edu/submissions/${avaSub}`, ava);
    expect(s.body.grades).toBeUndefined();
    expect(s.body.total).toBeNull();
    expect(s.body.rubric).toEqual([]);
    expect(s.body.assignment.questions[0].expected_md).toBeUndefined();
    expect((await call(t, "GET", `/v1/edu/submissions/${avaSub}`, ben)).status).toBe(404);
    const r = await call(t, "POST", `/v1/edu/assignments/${asgId}/release`, teacher, {});
    expect(r.body.released).toEqual([]);
    expect(r.body.skipped.map((x: { reason: string }) => x.reason)).toEqual(["needs_review", "needs_review"]);
  });

  it("teacher edits recompute the score; rubric item edits re-score everyone in one transaction", async () => {
    const s = await call(t, "GET", `/v1/edu/submissions/${avaSub}`, teacher);
    const g1 = s.body.grades.find((g: { questionId: string }) => g.questionId === "q1");
    const g2 = s.body.grades.find((g: { questionId: string }) => g.questionId === "q2");
    expect((await call(t, "PATCH", `/v1/edu/question-grades/${g1.id}`, ava, { status: "approved" })).status).toBe(404);
    expect((await call(t, "PATCH", `/v1/edu/question-grades/${g1.id}`, teacher, { appliedItems: [rubricIds.c1], status: "edited" })).status).toBe(400);
    expect((await call(t, "PATCH", `/v1/edu/question-grades/${g1.id}`, teacher, { status: "approved" })).body).toMatchObject({ score: 2, status: "approved" });
    // the teacher moves the pin; a pin for an item that is not applied is ignored
    const moved = await call(t, "PATCH", `/v1/edu/question-grades/${g1.id}`, teacher, { anchors: [{ itemId: rubricIds.d1, page: 1, box: [0.5, 0.5, 0.2, 0.05] }, { itemId: rubricIds.d2, page: 1, box: [0, 0, 0.1, 0.1] }], status: "approved" });
    expect(moved.body.anchors).toEqual([{ itemId: rubricIds.d1, page: 1, box: [0.5, 0.5, 0.2, 0.05] }]);
    expect((await call(t, "PATCH", `/v1/edu/question-grades/${g1.id}`, teacher, { anchors: [{ itemId: rubricIds.d1, page: 1, box: [0.5, 0.5, 2, 0.05] }], status: "approved" })).status).toBe(400);
    // un-applying the item drops its pin; re-applying leaves it unpinned
    expect((await call(t, "PATCH", `/v1/edu/question-grades/${g1.id}`, teacher, { appliedItems: [], status: "edited" })).body).toMatchObject({ anchors: [], score: 3 });
    expect((await call(t, "PATCH", `/v1/edu/question-grades/${g1.id}`, teacher, { appliedItems: [rubricIds.d1], status: "approved" })).body).toMatchObject({ anchors: [], score: 2 });
    const e2 = await call(t, "PATCH", `/v1/edu/question-grades/${g2.id}`, teacher, { adjustments: [{ points: -0.5, reason: "missing units" }], feedbackMd: "Almost.", status: "edited" });
    expect(e2.body).toMatchObject({ score: 1.5, status: "edited", feedbackMd: "Almost." });
    let sub = await call(t, "GET", `/v1/edu/submissions/${avaSub}`, teacher);
    expect(sub.body).toMatchObject({ status: "reviewed", total: 3.5 });

    // d1 −1 → −3: both students had it applied on q1 → 2 grades change; Ava q1 = max(0, 3 − 3) = 0.
    const p = await call(t, "PATCH", `/v1/edu/rubric-items/${rubricIds.d1}`, teacher, { points: -3 });
    expect(p.body.affected).toBe(2);
    sub = await call(t, "GET", `/v1/edu/submissions/${avaSub}`, teacher);
    expect(sub.body.grades.find((g: { questionId: string }) => g.questionId === "q1").score).toBe(0);
    expect(sub.body.total).toBe(1.5);
    // c1 becomes a deduction item: q2's base becomes max (2): Ava 2 + (−2) + c2 (+1) + adj (−0.5) = 0.5, Ben 2 − 2 + 1 = 1.
    const k = await call(t, "PATCH", `/v1/edu/rubric-items/${rubricIds.c1}`, teacher, { kind: "deduction", points: -2 });
    expect(k.body.affected).toBe(2);
    sub = await call(t, "GET", `/v1/edu/submissions/${avaSub}`, teacher);
    expect(sub.body.grades.find((g: { questionId: string }) => g.questionId === "q2").score).toBe(0.5);
    expect(sub.body.total).toBe(0.5);
    const benView = await call(t, "GET", `/v1/edu/submissions/${benSub}`, teacher);
    expect(benView.body.grades.find((g: { questionId: string }) => g.questionId === "q2").score).toBe(1);
    // Label-only edits don't touch scores.
    expect((await call(t, "PATCH", `/v1/edu/rubric-items/${rubricIds.d2}`, teacher, { label: "Method" })).body.affected).toBe(0);
    expect((await call(t, "PATCH", `/v1/edu/rubric-items/${rubricIds.d2}`, ava, { points: 0 })).status).toBe(403);
  });

  it("release: reviewed submissions only; the student then sees grades and applied rubric items", async () => {
    const sub = await listen([userChannel(ava.auth.user.id)]);
    const r = await call(t, "POST", `/v1/edu/assignments/${asgId}/release`, teacher, {});
    expect(r.body.released).toEqual([avaSub]);
    expect(r.body.skipped).toEqual([{ id: benSub, reason: "needs_review" }]);
    await sub.waitFor((m) => m.message.includes('"released"'));
    sub.close();
    const s = await call(t, "GET", `/v1/edu/submissions/${avaSub}`, ava);
    expect(s.body.status).toBe("released");
    expect(s.body.total).toBe(0.5);
    expect(s.body.grades).toHaveLength(2);
    expect(s.body.rubric.map((x: { id: string }) => x.id).sort()).toEqual([rubricIds.d1, rubricIds.c1, rubricIds.c2].sort());
    expect(s.body.pages[0].url).toMatch(/\/v1\/blobs\/edu\/.+\?exp=\d+&sig=/);
    // the rubric opens to a student once their own work is released (ben's is not)
    expect((await call(t, "GET", `/v1/edu/assignments/${asgId}/rubric`, ava)).status).toBe(200);
    expect((await call(t, "GET", `/v1/edu/assignments/${asgId}/rubric`, ben)).status).toBe(403);
    const m = await call(t, "GET", `/v1/edu/mastery?classId=${classId}`, ava);
    expect(m.body.topics.find((x: { topicKey: string }) => x.topicKey === "fractions").score).toBe(0);
  });

  it("regrade requests: student on released work only; teacher inbox and resolve", async () => {
    expect((await call(t, "POST", `/v1/edu/submissions/${benSub}/regrade-requests`, ben, { questionId: "q1", message: "?" })).status).toBe(409);
    expect((await call(t, "POST", `/v1/edu/submissions/${avaSub}/regrade-requests`, ben, { questionId: "q1", message: "?" })).status).toBe(404);
    const sub = await listen([userChannel(teacher.auth.user.id)]);
    const r = await call(t, "POST", `/v1/edu/submissions/${avaSub}/regrade-requests`, ava, { questionId: "q1", message: "My sign was right on step 2" });
    expect(r.status).toBe(201);
    await sub.waitFor((m) => m.message.includes('"regrade"'));
    sub.close();
    expect((await call(t, "POST", `/v1/edu/submissions/${avaSub}/regrade-requests`, ava, { questionId: "q1", message: "again" })).status).toBe(409);
    expect((await call(t, "POST", `/v1/edu/submissions/${avaSub}/regrade-requests`, ava, { questionId: "q9", message: "x" })).status).toBe(404);
    const inbox = await call(t, "GET", `/v1/edu/classes/${classId}/regrade-requests?status=open`, teacher);
    expect(inbox.body).toHaveLength(1);
    expect(inbox.body[0]).toMatchObject({ assignmentTitle: "Fractions worksheet", studentName: "Ava Chen" });
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/regrade-requests`, ava)).status).toBe(403);
    const p = await call(t, "PATCH", `/v1/edu/regrade-requests/${r.body.id}`, teacher, { status: "resolved", responseMd: "You're right, fixed." });
    expect(p.body).toMatchObject({ status: "resolved", responseMd: "You're right, fixed." });
    expect((await call(t, "PATCH", `/v1/edu/regrade-requests/${r.body.id}`, ava, { status: "open" })).status).toBe(404);
  });

  it("AI regrade of one question re-runs the model for that grade only", async () => {
    const s = await call(t, "GET", `/v1/edu/submissions/${benSub}`, teacher);
    const g = s.body.grades.find((x: { questionId: string }) => x.questionId === "q2");
    const before = chat.calls.length;
    const j = await call(t, "POST", `/v1/edu/question-grades/${g.id}/regrade`, teacher);
    expect(j.status).toBe(202);
    await until(async () => (await call(t, "GET", `/v1/edu/grading-jobs/${j.body.id}`, teacher)).body.status === "done");
    expect(chat.calls.length - before).toBe(1);
  });

  it("a model that keeps failing leaves grades pending with a note (retried once)", async () => {
    const a = await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, teacher, { title: "Quick check", kind: "written", questions: [{ id: "q1", label: "1", prompt_md: "2+2", points: 1 }] });
    await call(t, "POST", `/v1/edu/assignments/${a.body.id}/publish`, teacher, {});
    await call(t, "POST", `/v1/edu/assignments/${a.body.id}/submissions`, ben, { textMd: "4" });
    failMode = true;
    const before = chat.calls.length;
    const j = await call(t, "POST", `/v1/edu/assignments/${a.body.id}/grade`, teacher, {});
    await until(async () => ["done", "failed"].includes((await call(t, "GET", `/v1/edu/grading-jobs/${j.body.id}`, teacher)).body.status));
    failMode = false;
    expect(chat.calls.length - before).toBe(2);
    const job = await call(t, "GET", `/v1/edu/grading-jobs/${j.body.id}`, teacher);
    expect(job.body).toMatchObject({ status: "failed", failed: 1, done: 1 });
    const subs = await call(t, "GET", `/v1/edu/assignments/${a.body.id}/submissions`, teacher);
    const grade = subs.body.submissions.find((x: { studentId: string }) => x.studentId === ben.auth.user.id).grades[0];
    expect(grade.status).toBe("pending");
    expect(grade.feedbackMd).toMatch(/AI grading failed/);
  });
});

describe("quiz assignments", () => {
  it("students take the quiz without the key; results stay hidden until release", async () => {
    const q = await call(t, "POST", "/v1/edu/quizzes", teacher, { title: "Unit quiz", mode: "test", classId, questions: [
      { id: "a", kind: "mcq", prompt_md: "1/2 = ?", points: 1, topic: "Fractions", choices: [{ id: "x", md: "0.5" }, { id: "y", md: "0.2" }], answer: "x" },
      { id: "b", kind: "numeric", prompt_md: "0.25 × 4", points: 1, topic: "Decimals", answer: 1 },
    ] });
    expect((await call(t, "POST", "/v1/edu/quizzes", ava, { title: "x", classId, questions: [{ id: "a", kind: "fill", prompt_md: "x", answer: "y" }] })).status).toBe(403);
    const a = await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, teacher, { title: "Unit quiz", kind: "quiz", quizId: q.body.id });
    expect(a.body.points).toBe(2);
    expect((await call(t, "GET", `/v1/edu/quizzes/${q.body.id}`, ava)).status).toBe(404); // assignment still a draft
    await call(t, "POST", `/v1/edu/assignments/${a.body.id}/publish`, teacher, {});
    const g = await call(t, "GET", `/v1/edu/quizzes/${q.body.id}?key=1`, ava);
    expect(g.body.hasKey).toBe(false);
    expect(g.body.questions[0].answer).toBeUndefined();
    const at = await call(t, "POST", `/v1/edu/quizzes/${q.body.id}/attempts`, ava);
    const ans = await call(t, "POST", `/v1/edu/attempts/${at.body.id}/answer`, ava, { questionId: "a", response: "x" });
    expect(ans.body).toEqual({ recorded: true, max: 1 });
    await call(t, "POST", `/v1/edu/attempts/${at.body.id}/answer`, ava, { questionId: "b", response: "2" });
    const fin = await call(t, "POST", `/v1/edu/attempts/${at.body.id}/finish`, ava);
    expect(fin.body).toMatchObject({ submitted: true, max: 2 });
    expect(fin.body.score).toBeUndefined();
    const ga = await call(t, "GET", `/v1/edu/attempts/${at.body.id}`, ava);
    expect(ga.body.score).toBeNull();
    expect(ga.body.answers[0].correct).toBeUndefined();
    const s = await call(t, "GET", `/v1/edu/submissions/${fin.body.submissionId}`, teacher);
    expect(s.body).toMatchObject({ status: "graded", total: 1, quizAttemptId: at.body.id });
    expect((await call(t, "GET", `/v1/edu/attempts/${at.body.id}`, teacher)).body.score).toBe(1);
  });
});

describe("printable template and bulk upload", () => {
  it("template.pdf has a name box and records answer regions", async () => {
    const res = await t.app.inject({ method: "GET", url: `/v1/edu/assignments/${asgId}/template.pdf`, headers: teacher.headers });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const a = await call(t, "GET", `/v1/edu/assignments/${asgId}`, teacher);
    expect(a.body.questions[0].region).toMatchObject({ page: 1 });
    expect(a.body.questions[0].region.box.every((v: number) => v >= 0 && v <= 1)).toBe(true);
    expect((await t.app.inject({ method: "GET", url: `/v1/edu/assignments/${asgId}/template.pdf`, headers: outsider.headers })).statusCode).toBe(404);
  });

  it("bulk: a 2-page PDF split one page per student, matched by name box OCR, then confirmed", async () => {
    const two = await buildTemplatePdf("Scans", Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, label: String(i + 1), prompt_md: "Long question text. ".repeat(20), points: 3 })));
    const up = await upload(t, "/v1/blobs", teacher.headers, two.pdf, "application/pdf");
    expect(up.body.mime).toBe("application/pdf");
    // page 3: the name-box crop reads nothing, the top-of-page fallback (phone photos) reads Ben
    ocrNames.push("Ava Chen", "Zed Unknown", "", "Benjamin Okafor");
    const d = await call(t, "POST", `/v1/edu/assignments/${asgId}/bulk`, teacher, { blobs: [up.body.key], split: "pages_per_student", pagesPerStudent: 1, matchBy: "name_box" });
    expect(d.status).toBe(200);
    expect(d.body.draft).toHaveLength(3); // the 6-question template is 3 pages
    expect(d.body.draft[0]).toMatchObject({ studentId: ava.auth.user.id, studentName: "Ava Chen", matchedBy: "name_box", readName: "Ava Chen" });
    expect(d.body.draft[1]).toMatchObject({ studentId: null, studentName: "Zed Unknown", matchedBy: null });
    expect(d.body.draft[2]).toMatchObject({ studentId: ben.auth.user.id, matchedBy: "name_box", readName: "Benjamin Okafor" });
    expect(d.body.draft[0].pages[0]).toMatchObject({ w: expect.any(Number), h: 1600 });
    expect((await call(t, "POST", `/v1/edu/assignments/${asgId}/bulk`, ava, { blobs: [up.body.key], split: "per_file" })).status).toBe(403);
    // the teacher assigns the unmatched page to Ben and confirms
    const draft = d.body.draft.slice(0, 2).map((x: Record<string, unknown>, i: number) => (i === 1 ? { ...x, studentId: ben.auth.user.id } : x));
    const c = await call(t, "POST", `/v1/edu/assignments/${asgId}/bulk/confirm`, teacher, { draft });
    expect(c.status).toBe(200);
    expect(c.body.submissions.map((s: { source: string; status: string }) => [s.source, s.status])).toEqual([["upload", "submitted"], ["upload", "submitted"]]);
    expect((await call(t, "POST", `/v1/edu/assignments/${asgId}/bulk/confirm`, teacher, { draft: [{ ...draft[0], studentId: outsider.auth.user.id }] })).status).toBe(400);
  });

  it("bulk: per-file with file-name matching", async () => {
    const img = await upload(t, "/v1/blobs", teacher.headers, await jpegWithExif(300, 400, 1));
    const d = await call(t, "POST", `/v1/edu/assignments/${asgId}/bulk`, teacher, { blobs: [{ key: img.body.key, filename: "okafor_benjamin_hw3.jpg" }], split: "per_file", matchBy: "filename" });
    expect(d.body.draft[0]).toMatchObject({ studentId: ben.auth.user.id, matchedBy: "filename" });
  });
});

describe("insights", () => {
  it("per-question averages, rubric hit rates, reteach and at-risk (≥2 signals)", async () => {
    // A past-due assignment Ava never handed in → "missing work".
    const late = await call(t, "POST", `/v1/edu/classes/${classId}/assignments`, teacher, { title: "Old HW", kind: "written", dueAt: new Date(t.clock.now() - 86_400_000).toISOString(), questions: [{ id: "q1", label: "1", prompt_md: "x", points: 1 }] });
    await call(t, "POST", `/v1/edu/assignments/${late.body.id}/publish`, teacher, {});
    // Ava's worksheet total was 1.5/5 before the bulk confirm replaced it; restore a graded total for the signal.
    await t.ctx.db.execute(sql`update submissions set total = 1.5, status = 'released' where assignment_id = ${asgId} and student_id = ${ava.auth.user.id}`);
    // Ava's own study outside the class (class_id null) is hers: never in the teacher's view.
    await t.ctx.db.execute(sql`insert into mastery (user_id, topic_key, class_id, score, evidence) values (${ava.auth.user.id}, 'personal-anxiety-notes', null, 0.05, 3)`);
    const i = await call(t, "GET", `/v1/edu/classes/${classId}/insights`, teacher);
    expect(i.status).toBe(200);
    expect(i.body.byQuestion.length).toBeGreaterThan(0);
    const d1 = i.body.byRubricItem.find((x: { itemId: string }) => x.itemId === rubricIds.d1);
    expect(d1).toMatchObject({ kind: "deduction" });
    // Ava: fractions 0 (released worksheet) then a correct quiz answer → 0.3; decimals 0.25 then wrong → 0.175.
    expect(i.body.reteach.map((r: { topicKey: string }) => r.topicKey)).toEqual(["decimals", "fractions"]);
    expect(i.body.reteach[0].avg).toBeCloseTo(0.175, 3);
    const risk = i.body.atRisk.find((x: { studentId: string }) => x.studentId === ava.auth.user.id);
    expect(risk.flags).toEqual(expect.arrayContaining(["low_average", "missing_work"]));
    expect(i.body.usage.students).toBe(2);
    expect((await call(t, "GET", `/v1/edu/classes/${classId}/insights`, ava)).status).toBe(403);
    const pr = await call(t, "POST", `/v1/edu/classes/${classId}/practice`, teacher, { topicKeys: ["fractions"], studentIds: [ava.auth.user.id], kind: "quiz" });
    expect(pr.body).toMatchObject({ requested: false, kind: "quiz" });
    expect(pr.body.prompt).toContain("fractions");
    expect((await call(t, "POST", `/v1/edu/classes/${classId}/practice`, teacher, { topicKeys: ["x"], studentIds: [outsider.auth.user.id], kind: "deck" })).status).toBe(400);
  });

  it("archiving a class (owner only) disables the code", async () => {
    expect((await call(t, "DELETE", `/v1/edu/classes/${classId}`, ava)).status).toBe(403);
    expect((await call(t, "DELETE", `/v1/edu/classes/${classId}`, teacher)).status).toBe(204);
    expect((await call(t, "GET", "/v1/edu/classes", teacher)).body).toEqual([]);
  });
});
