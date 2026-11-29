import { describe, expect, it } from "vitest";
import { HermesClient, deviceKeyFromSeed, memoryStore } from "../index";
import { eduApi, type EduApi } from "./api.ts";

function setup() {
  const calls: Array<{ method: string; path: string; body: unknown; headers: Record<string, string> }> = [];
  const fake = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const raw = init?.body;
    const body = typeof raw === "string" ? JSON.parse(raw) : raw instanceof ArrayBuffer ? `bytes:${raw.byteLength}` : raw ?? null;
    calls.push({ method: init?.method ?? "GET", path: u.pathname + u.search, body, headers: (init?.headers ?? {}) as Record<string, string> });
    if (u.pathname.includes("/export/") && !u.search.includes("pdf")) return new Response("front,back\r\n", { status: 200 });
    return new Response(init?.method === "DELETE" ? null : JSON.stringify({ ok: true }), { status: init?.method === "DELETE" ? 204 : 200 });
  }) as unknown as typeof fetch;
  const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
  return { edu: eduApi(c), calls };
}

type Case = [keyof EduApi, unknown[], string, string, unknown?];
const cases: Case[] = [
  ["home", [], "GET", "/v1/edu/home"],
  ["sets", [], "GET", "/v1/edu/sets"],
  ["createSet", [{ title: "Bio" }], "POST", "/v1/edu/sets", { title: "Bio" }],
  ["set", ["s 1"], "GET", "/v1/edu/sets/s%201"],
  ["updateSet", ["s1", { title: "B" }], "PATCH", "/v1/edu/sets/s1", { title: "B" }],
  ["deleteSet", ["s1"], "DELETE", "/v1/edu/sets/s1"],
  ["addSource", ["s1", { kind: "url", ref: "https://x", title: "X" }], "POST", "/v1/edu/sets/s1/sources", { kind: "url", ref: "https://x", title: "X" }],
  ["deleteSource", ["s1", "src1"], "DELETE", "/v1/edu/sets/s1/sources/src1"],
  ["notes", ["n1"], "GET", "/v1/edu/notes/n1"],
  ["updateNotes", ["n1", { bodyMd: "x" }], "PATCH", "/v1/edu/notes/n1", { bodyMd: "x" }],
  ["deleteNotes", ["n1"], "DELETE", "/v1/edu/notes/n1"],
  ["deck", ["d1"], "GET", "/v1/edu/decks/d1"],
  ["createDeck", [{ title: "D", cards: [] }], "POST", "/v1/edu/decks", { title: "D", cards: [] }],
  ["updateDeck", ["d1", { title: "E" }], "PATCH", "/v1/edu/decks/d1", { title: "E" }],
  ["deleteDeck", ["d1"], "DELETE", "/v1/edu/decks/d1"],
  ["putCards", ["d1", []], "PUT", "/v1/edu/decks/d1/cards", { cards: [] }],
  ["importCards", ["d1", { format: "quizlet", text: "a\tb" }], "POST", "/v1/edu/decks/d1/import", { format: "quizlet", text: "a\tb" }],
  ["reviewDue", [{ deckId: "d1", limit: 20 }], "GET", "/v1/edu/review/due?deckId=d1&limit=20"],
  ["review", [{ cardId: "c1", rating: 3, durationMs: 1200 }], "POST", "/v1/edu/review", { cardId: "c1", rating: 3, durationMs: 1200 }],
  ["quiz", ["q1", { key: true }], "GET", "/v1/edu/quizzes/q1?key=1"],
  ["createQuiz", [{ title: "Q", questions: [] }], "POST", "/v1/edu/quizzes", { title: "Q", questions: [] }],
  ["updateQuiz", ["q1", { title: "R" }], "PATCH", "/v1/edu/quizzes/q1", { title: "R" }],
  ["deleteQuiz", ["q1"], "DELETE", "/v1/edu/quizzes/q1"],
  ["startAttempt", ["q1"], "POST", "/v1/edu/quizzes/q1/attempts", {}],
  ["answer", ["a1", { questionId: "x", response: "b" }], "POST", "/v1/edu/attempts/a1/answer", { questionId: "x", response: "b" }],
  ["finishAttempt", ["a1"], "POST", "/v1/edu/attempts/a1/finish", {}],
  ["attempt", ["a1"], "GET", "/v1/edu/attempts/a1"],
  ["plan", ["p1"], "GET", "/v1/edu/plans/p1"],
  ["updatePlan", ["p1", { title: "P" }], "PATCH", "/v1/edu/plans/p1", { title: "P" }],
  ["planToCalendar", ["p1", "google"], "POST", "/v1/edu/plans/p1/calendar", { provider: "google" }],
  ["mastery", [{ setId: "s1" }], "GET", "/v1/edu/mastery?setId=s1"],
  ["exportText", ["deck", "d1", "csv"], "GET", "/v1/edu/export/deck/d1?format=csv&key=0"],
  ["exportPdf", ["quiz", "q1", true], "GET", "/v1/edu/export/quiz/q1?format=pdf&key=1"],
  ["classes", [], "GET", "/v1/edu/classes"],
  ["createClass", [{ name: "P3" }], "POST", "/v1/edu/classes", { name: "P3" }],
  ["class", ["c1"], "GET", "/v1/edu/classes/c1"],
  ["updateClass", ["c1", { joinEnabled: false }], "PATCH", "/v1/edu/classes/c1", { joinEnabled: false }],
  ["deleteClass", ["c1"], "DELETE", "/v1/edu/classes/c1"],
  ["rotateJoinCode", ["c1"], "POST", "/v1/edu/classes/c1/join-code/rotate", {}],
  ["join", ["ABCD2345"], "POST", "/v1/edu/join", { code: "ABCD2345" }],
  ["members", ["c1"], "GET", "/v1/edu/classes/c1/members"],
  ["invite", ["c1", ["a@x.test"]], "POST", "/v1/edu/classes/c1/invites", { emails: ["a@x.test"], role: "student" }],
  ["removeMember", ["c1", "u1"], "DELETE", "/v1/edu/classes/c1/members/u1"],
  ["materials", ["c1"], "GET", "/v1/edu/classes/c1/materials"],
  ["addMaterial", ["c1", { title: "T", kind: "url", ref: "https://x" }], "POST", "/v1/edu/classes/c1/materials", { title: "T", kind: "url", ref: "https://x" }],
  ["setMaterialPublished", ["m1", true], "PATCH", "/v1/edu/materials/m1", { published: true }],
  ["assignments", ["c1"], "GET", "/v1/edu/classes/c1/assignments"],
  ["createAssignment", ["c1", { title: "W", kind: "written" }], "POST", "/v1/edu/classes/c1/assignments", { title: "W", kind: "written" }],
  ["assignment", ["as1"], "GET", "/v1/edu/assignments/as1"],
  ["updateAssignment", ["as1", { title: "X" }], "PATCH", "/v1/edu/assignments/as1", { title: "X" }],
  ["deleteAssignment", ["as1"], "DELETE", "/v1/edu/assignments/as1"],
  ["publishAssignment", ["as1"], "POST", "/v1/edu/assignments/as1/publish", {}],
  ["templatePdf", ["as1"], "GET", "/v1/edu/assignments/as1/template.pdf"],
  ["rubric", ["as1"], "GET", "/v1/edu/assignments/as1/rubric"],
  ["putRubric", ["as1", []], "PUT", "/v1/edu/assignments/as1/rubric", { items: [] }],
  ["updateRubricItem", ["r1", { points: -1 }], "PATCH", "/v1/edu/rubric-items/r1", { points: -1 }],
  ["submissions", ["as1"], "GET", "/v1/edu/assignments/as1/submissions"],
  ["submit", ["as1", { textMd: "hi" }], "POST", "/v1/edu/assignments/as1/submissions", { textMd: "hi" }],
  ["bulkUpload", ["as1", { blobs: ["edu/x.png"], split: "per_file", matchBy: "filename" }], "POST", "/v1/edu/assignments/as1/bulk", { blobs: ["edu/x.png"], split: "per_file", matchBy: "filename" }],
  ["bulkConfirm", ["as1", []], "POST", "/v1/edu/assignments/as1/bulk/confirm", { draft: [] }],
  ["grade", ["as1"], "POST", "/v1/edu/assignments/as1/grade", {}],
  ["gradingJob", ["j1"], "GET", "/v1/edu/grading-jobs/j1"],
  ["updateQuestionGrade", ["g1", { status: "approved" }], "PATCH", "/v1/edu/question-grades/g1", { status: "approved" }],
  ["gradeByHand", ["sb1", "q1", { status: "edited" }], "PUT", "/v1/edu/submissions/sb1/question-grades/q1", { status: "edited" }],
  ["regradeWithAi", ["g1"], "POST", "/v1/edu/question-grades/g1/regrade", {}],
  ["release", ["as1", { lms: true }], "POST", "/v1/edu/assignments/as1/release", { lms: true }],
  ["submission", ["sb1"], "GET", "/v1/edu/submissions/sb1"],
  ["requestRegrade", ["sb1", { questionId: "q1", message: "pls" }], "POST", "/v1/edu/submissions/sb1/regrade-requests", { questionId: "q1", message: "pls" }],
  ["regradeRequests", ["c1"], "GET", "/v1/edu/classes/c1/regrade-requests"],
  ["resolveRegrade", ["rr1", { status: "resolved" }], "PATCH", "/v1/edu/regrade-requests/rr1", { status: "resolved" }],
  ["insights", ["c1"], "GET", "/v1/edu/classes/c1/insights"],
  ["assignPractice", ["c1", { topicKeys: ["t"], studentIds: [], kind: "quiz" }], "POST", "/v1/edu/classes/c1/practice", { topicKeys: ["t"], studentIds: [], kind: "quiz" }],
  ["createCapture", [{ kind: "chat" }], "POST", "/v1/capture", { target: { kind: "chat" } }],
  ["capture", ["cap1"], "GET", "/v1/capture/cap1"],
  ["closeCapture", ["cap1"], "DELETE", "/v1/capture/cap1"],
  ["consumeCapture", ["cap1", ["i1"]], "POST", "/v1/capture/cap1/consume", { itemIds: ["i1"] }],
  ["capturePublic", ["tok"], "GET", "/v1/capture/t/tok"],
  ["captureUpload", ["tok", new Uint8Array([1, 2, 3]), "image/png"], "POST", "/v1/capture/t/tok/items", "bytes:3"],
  ["captureDelete", ["tok", "i1"], "DELETE", "/v1/capture/t/tok/items/i1"],
  ["captureDone", ["tok"], "POST", "/v1/capture/t/tok/done", {}],
  ["blob", ["edu/a b.png", { sig: "s", exp: 9 }], "GET", "/v1/blobs/edu/a%20b.png?sig=s&exp=9"],
  ["uploadBlob", [new ArrayBuffer(4), "image/png", "Ada L.png"], "POST", "/v1/blobs?name=Ada%20L.png", "bytes:4"],
  ["lmsStatus", [], "GET", "/v1/edu/lms/status"],
  ["lmsCourses", ["canvas"], "GET", "/v1/edu/lms/canvas/courses"],
  ["lmsLink", ["c1", { provider: "classroom", courseId: "42" }], "POST", "/v1/edu/classes/c1/lms/link", { provider: "classroom", courseId: "42" }],
  ["lmsSync", ["c1", ["roster"]], "POST", "/v1/edu/classes/c1/lms/sync", { kinds: ["roster"] }],
  ["lmsRoster", ["c1"], "GET", "/v1/edu/classes/c1/lms/roster"],
  ["school", [], "GET", "/v1/edu/school"],
  ["updateSchoolPolicy", [{ defaults: { tutorMode: "socratic" }, locks: { tutorMode: true } }], "PATCH", "/v1/edu/school/policy", { defaults: { tutorMode: "socratic" }, locks: { tutorMode: true } }],
  ["schoolClasses", [], "GET", "/v1/edu/school/classes"],
  ["schoolPeople", ["teachers"], "GET", "/v1/edu/school/teachers"],
  ["setUnder13", ["u1", true], "PATCH", "/v1/edu/school/students/u1", { under13: true }],
  ["schoolAudit", [20], "GET", "/v1/edu/school/audit?limit=20"],
  ["schoolExport", [], "GET", "/v1/edu/school/export"],
  ["guardians", [], "GET", "/v1/edu/school/guardians"],
  ["addGuardian", ["u1", "p@x.test"], "POST", "/v1/edu/school/guardians", { studentId: "u1", email: "p@x.test" }],
  ["resendGuardian", ["g1"], "POST", "/v1/edu/school/guardians/g1/resend"],
  ["removeGuardian", ["g1"], "DELETE", "/v1/edu/school/guardians/g1"],
  ["guardianDigestPreview", ["g1"], "GET", "/v1/edu/school/guardians/g1/digest"],
  ["verifyGuardian", ["tok"], "POST", "/v1/edu/guardians/verify", { token: "tok" }],
  ["guardianSummary", [], "GET", "/v1/edu/guardian/summary"],
  ["orgCurrent", [], "GET", "/v1/orgs/current"],
  ["createSchool", ["Lakeview High", "lakeview.edu"], "POST", "/v1/orgs", { name: "Lakeview High", kind: "school", domain: "lakeview.edu" }],
  ["inviteToSchool", [["a@x.test"], "teacher"], "POST", "/v1/orgs/current/invites", { emails: ["a@x.test"], role: "teacher", groupIds: [] }],
  ["setSchoolRole", ["u1", "teacher"], "PATCH", "/v1/orgs/current/members/u1", { role: "teacher" }],
  // personal grading batches (contract §2.9)
  ["createBatch", [{ title: "W", questions: [] }], "POST", "/v1/edu/assignments", { title: "W", questions: [] }],
  ["batches", [], "GET", "/v1/edu/assignments?personal=1"],
  ["batchSummary", ["a1"], "GET", "/v1/edu/assignments/a1/summary"],
  ["gradesCsv", ["a1"], "GET", "/v1/edu/assignments/a1/grades.csv"],
  ["feedbackPdf", [{ assignmentId: "a1" }], "GET", "/v1/edu/assignments/a1/feedback.pdf"],
  ["lmsWork", ["classroom", "c 1"], "GET", "/v1/edu/lms/classroom/courses/c%201/work"],
  ["lmsImport", ["canvas", { courseId: "c1", workId: "w1" }], "POST", "/v1/edu/lms/canvas/import", { courseId: "c1", workId: "w1" }],
  ["passback", ["a1"], "POST", "/v1/edu/assignments/a1/passback", {}],
  // learner profile (§2.8)
  ["profile", [], "GET", "/v1/edu/profile"],
  ["updateProfile", [{ role: "student" }], "PATCH", "/v1/edu/profile", { role: "student" }],
];

describe("eduApi", () => {
  it("covers every method", () => {
    const { edu } = setup();
    // URL builders (exportUrl, gradesCsvUrl, feedbackPdfUrl) make no request: checked below.
    const names = Object.keys(edu).filter((k) => !k.endsWith("Url"));
    expect(new Set(cases.map((c) => c[0]))).toEqual(new Set(names));
  });
  it("builds download URLs for CSV and feedback PDFs", () => {
    const { edu } = setup();
    expect(edu.gradesCsvUrl("a 1")).toBe("/v1/edu/assignments/a%201/grades.csv");
    expect(edu.feedbackPdfUrl({ submissionId: "s1" })).toBe("/v1/edu/submissions/s1/feedback.pdf");
    expect(edu.feedbackPdfUrl({ assignmentId: "a1" })).toBe("/v1/edu/assignments/a1/feedback.pdf");
  });
  it.each(cases)("%s → %s %s", async (name, args, method, path, body) => {
    const { edu, calls } = setup();
    await (edu[name] as (...a: unknown[]) => Promise<unknown>)(...args);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe(method);
    expect(calls[0]!.path).toBe(path);
    if (body !== undefined) expect(calls[0]!.body).toEqual(body);
    else if (method === "GET" || method === "DELETE") expect(calls[0]!.body).toBeNull();
  });
  it("sends raw image bodies with their content type and builds export URLs", async () => {
    const { edu, calls } = setup();
    await edu.captureUpload("tok", new ArrayBuffer(5), "image/jpeg");
    expect(calls[0]!.headers["content-type"]).toBe("image/jpeg");
    expect(calls[0]!.headers.authorization).toBeUndefined();
    expect(await edu.exportText("grades", "as1", "csv", true)).toBe("front,back\r\n");
    expect(edu.exportUrl("deck", "d1", "anki")).toBe("/v1/edu/export/deck/d1?format=anki&key=0");
    await edu.blob("edu/x.png");
    expect(calls.at(-1)!.path).toBe("/v1/blobs/edu/x.png");
    await edu.reviewDue();
    expect(calls.at(-1)!.path).toBe("/v1/edu/review/due");
  });
});
