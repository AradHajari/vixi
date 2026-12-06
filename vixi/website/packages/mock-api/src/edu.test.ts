import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HermesApiError, HermesClient, deviceKeyFromSeed, memoryStore, type ChatEvent } from "@hermes/client";
import { eduApi, findEduLinks, findGraphBlocks, parseGraphSpec, type EduApi } from "@hermes/client/edu";
import type { Assignment, AttemptFinish, CaptureEvent, EduEvent, EduMistakes, InternalBulkConfirmed, InternalBulkProposal, InternalGradingJob, Submission } from "@hermes/protocol";
import { WebSocket } from "ws";
import { grayPng, imageSize, worksheetPng } from "./edu";
import { createMockServer } from "./server";

// Classes on (MOCK_EDU_CLASSES=1): the class tests create classes and join by code. The personal-only server is below.
const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 1, gradingMs: 300, eduClasses: true });
let urls: { apiUrl: string; edgeUrl: string };
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 25)); };
let seed = 40;
const mk = () => {
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(seed++));
  return new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "web" }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket });
};
const as = async (email: string, password: string) => { const c = mk(); await c.login(email, password); return { c, edu: eduApi(c) }; };
const fails = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { if (e instanceof HermesApiError) return { status: e.status, code: e.code, message: e.message, details: (e.body?.error as { details?: unknown } | undefined)?.details }; throw e; }
  throw new Error("expected the request to fail");
};
const frames = (c: HermesClient) => {
  const got: Array<{ ch: string; kind: string; body?: unknown }> = [];
  const conn = c.connect({ onFrame: (f) => got.push(f) });
  return { got, close: () => conn.close(), ready: () => until(() => got.length > 0) };
};
const chatText = async (c: HermesClient, message: string) => {
  const s = await c.createSession();
  const events: ChatEvent[] = [];
  await c.chat(s.id, message, (e) => events.push(e));
  const text = events.filter((e) => e.type === "assistant.delta").map((e) => (e as { delta: string }).delta).join("");
  return { text, tools: events.filter((e) => e.type === "tool.started").map((e) => (e as { name?: string; raw: { tool_name?: string } }).raw.tool_name) };
};

let student: { c: HermesClient; edu: EduApi };
let teacher: { c: HermesClient; edu: EduApi };
beforeAll(async () => {
  urls = await server.start();
  student = await as("student@hermes.test", "student-password");
  teacher = await as("teacher@hermes.test", "teacher-password");
});
afterAll(async () => { await server.stop(); });

describe("edu mock: study", () => {
  it("home shows the seeded set, due cards, streak, class, assignment and weak topics", async () => {
    const h = await student.edu.home();
    expect(h.sets.map((s) => s.title)).toEqual(["Biology: Photosynthesis"]);
    expect(h.sets[0]!.counts).toMatchObject({ sources: 2, notes: 1, decks: 1, quizzes: 1 });
    expect(h.dueCards).toBeGreaterThanOrEqual(4);
    expect(h.streak.current).toBe(3);
    expect(h.classes.map((c) => [c.name, c.role])).toEqual([["Period 3 Algebra", "student"]]);
    expect(h.classes[0]!.joinCode).toBeUndefined();
    expect(h.assignmentsDue[0]).toMatchObject({ title: "Linear Equations Worksheet", className: "Period 3 Algebra", submissionStatus: "released" });
    expect(h.upcoming.length).toBeGreaterThan(0);
    expect(h.weakTopics[0]!.topicKey).toBe("calvin-cycle");
  });

  it("set detail, notes, sources", async () => {
    const [set] = await student.edu.sets();
    const d = await student.edu.set(set!.id);
    expect(d.notes[0]!.bodyMd).toContain("# Photosynthesis");
    expect(d.decks[0]).toMatchObject({ title: "Photosynthesis", cardCount: 12 });
    expect(d.quizzes[0]).toMatchObject({ questionCount: 8, hasKey: true });
    expect(d.plans[0]!.items).toHaveLength(4);
    const n = await student.edu.updateNotes(d.notes[0]!.id, { title: "Photosynthesis (edited)" });
    expect(n.title).toBe("Photosynthesis (edited)");
    expect((await student.edu.notes(n.id)).title).toBe("Photosynthesis (edited)");
    const src = await student.edu.addSource(set!.id, { kind: "url", ref: "https://example.test/x", title: "Extra" });
    expect(src.status).toBe("pending");
    await until(async () => (await student.edu.set(set!.id)).sources.find((s) => s.id === src.id)?.status === "ready");
    await student.edu.deleteSource(set!.id, src.id);
    expect((await student.edu.set(set!.id)).sources).toHaveLength(2);
    expect(await fails(student.edu.deleteSource(set!.id, src.id))).toMatchObject({ status: 404, code: "not_found" });
    expect(await fails(teacher.edu.set(set!.id))).toMatchObject({ status: 404 });
  });

  it("set CRUD", async () => {
    const s = await student.edu.createSet({ title: "Chemistry", subject: "Chem", emoji: "⚗️" });
    expect((await student.edu.updateSet(s.id, { title: "Chemistry 2" })).title).toBe("Chemistry 2");
    await student.edu.updateSet(s.id, { archived: true });
    expect((await student.edu.sets()).some((x) => x.id === s.id)).toBe(false);
    await student.edu.deleteSet(s.id);
    expect(await fails(student.edu.set(s.id))).toMatchObject({ status: 404 });
    expect(await fails(student.edu.createSet({ title: " " }))).toMatchObject({ status: 400, code: "invalid" });
  });

  it("decks: create, replace cards, import, review with FSRS", async () => {
    const d = await student.edu.createDeck({ title: "Spanish", cards: [{ kind: "basic", front_md: "hola", back_md: "hello" }] });
    expect(d.cards).toHaveLength(1);
    const cards = await student.edu.putCards(d.id, [{ kind: "basic", front_md: "adiós", back_md: "bye" }, { ...d.cards[0]!, id: d.cards[0]!.id }]);
    expect(cards.map((c) => c.front_md)).toEqual(["adiós", "hola"]);
    expect(cards[1]!.id).toBe(d.cards[0]!.id);
    const imp = await student.edu.importCards(d.id, { format: "quizlet", text: "gato\tcat\nperro\tdog\nbad" });
    expect(imp).toMatchObject({ added: 2, skipped: 1 });
    expect(imp.deck.cards).toHaveLength(4);
    expect((await student.edu.importCards(d.id, { format: "anki", text: "#separator:tab\nuno\tone\n" })).added).toBe(1);
    expect((await student.edu.importCards(d.id, { format: "csv", text: "front,back\ndos,two" })).added).toBe(1);
    expect(await fails(student.edu.importCards(d.id, { format: "xls" as "csv", text: "" }))).toMatchObject({ status: 400 });
    expect((await student.edu.updateDeck(d.id, { title: "Spanish 1" })).title).toBe("Spanish 1");

    const due = await student.edu.reviewDue({ deckId: d.id });
    expect(due.counts.new).toBe(6);
    const first = due.cards[0]!;
    const r = await student.edu.review({ cardId: first.card.id, rating: 3, durationMs: 900 });
    expect(r.state).toMatchObject({ state: "learning", reps: 1, step: 1 });
    expect(Date.parse(r.state.due) - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(Object.keys(r.next)).toEqual(["1", "2", "3", "4"]);
    const again = await student.edu.review({ cardId: first.card.id, rating: 4 });
    expect(again.state.state).toBe("review");
    expect((await student.edu.deck(d.id)).states?.[first.card.id]?.state).toBe("review");
    expect(await fails(student.edu.review({ cardId: first.card.id, rating: 5 as 1 }))).toMatchObject({ status: 400 });
    expect(await fails(student.edu.review({ cardId: "nope", rating: 1 }))).toMatchObject({ status: 404 });
    const all = await student.edu.reviewDue({ limit: 3 });
    expect(all.cards.length).toBeLessThanOrEqual(3);
    expect(all.counts.learning + all.counts.review + all.counts.new).toBeGreaterThan(3);
    await student.edu.deleteDeck(d.id);
    expect(await fails(student.edu.deck(d.id))).toMatchObject({ status: 404 });
  });

  it("quiz attempt: every question kind graded server-side, then finished with topics", async () => {
    const [set] = await student.edu.sets();
    const quizId = (await student.edu.set(set!.id)).quizzes[0]!.id;
    const quiz = await student.edu.quiz(quizId);
    expect(quiz.hasKey).toBe(true);
    expect(new Set(quiz.questions.map((q) => q.kind))).toEqual(new Set(["mcq", "multi", "truefalse", "fill", "numeric", "math", "short", "order"]));
    const { id } = await student.edu.startAttempt(quizId);
    const ans = (questionId: string, response: unknown) => student.edu.answer(id, { questionId, response: response as string });
    expect(await ans("q1", "a")).toMatchObject({ correct: true, score: 1, expected: "Chlorophyll a" });
    expect(await ans("q2", ["a", "b"])).toMatchObject({ correct: false, score: 1.33 });
    expect(await ans("q3", "false")).toMatchObject({ correct: true });
    expect(await ans("q4", " rubisco ")).toMatchObject({ correct: true });
    expect(await ans("q5", "6")).toMatchObject({ correct: true });
    expect(await ans("q6", "3 + 4t")).toMatchObject({ correct: true, score: 2 });
    expect(await ans("q7", ["a", "b", "d", "c"])).toMatchObject({ correct: false, score: 1 });
    const short = await ans("q8", "Plants release oxygen for animals and make glucose, the food at the base of food chains.");
    expect(short).toMatchObject({ correct: true, score: 3 });
    expect("needsJudge" in short).toBe(false);
    expect((await ans("q8", "no idea")).score).toBe(0);
    expect(await fails(ans("zz", "a"))).toMatchObject({ status: 400 });
    const fin = await student.edu.finishAttempt(id);
    expect(fin).toMatchObject({ max: 13, missed: ["q2", "q7", "q8"] });
    expect((fin as AttemptFinish).byTopic["Light reactions"]).toEqual({ score: 2.33, max: 4 });
    expect((await student.edu.attempt(id)).finishedAt).not.toBeNull();
    expect(await fails(student.edu.finishAttempt(id))).toMatchObject({ status: 409, code: "attempt_finished" });
    expect((await student.edu.mastery({ setId: set!.id })).some((m) => m.topicKey === "Pigments" && m.score === 1)).toBe(true);
  });

  it("quiz create/patch/delete and answer stripping for class quizzes", async () => {
    const cls = (await teacher.edu.classes())[0]!;
    const q = await teacher.edu.createQuiz({ title: "Class quiz", classId: cls.id, questions: [{ id: "x", kind: "numeric", prompt_md: "2+2?", points: 1, answer: 4 }] });
    const seen = await student.edu.quiz(q.id, { key: true });
    expect(seen.hasKey).toBe(false);
    expect(seen.questions[0]!.answer).toBeUndefined();
    expect((await teacher.edu.quiz(q.id)).questions[0]!.answer).toBe(4);
    expect(await fails(student.edu.updateQuiz(q.id, { title: "hack" }))).toMatchObject({ status: 403 });
    expect((await teacher.edu.updateQuiz(q.id, { title: "Class quiz 2", mode: "test" })).title).toBe("Class quiz 2");
    const { id } = await student.edu.startAttempt(q.id);
    expect(await student.edu.answer(id, { questionId: "x", response: "4" })).toEqual({ correct: true, score: 1, max: 1 }); // test mode: no key yet
    await teacher.edu.deleteQuiz(q.id);
    expect(await fails(teacher.edu.quiz(q.id))).toMatchObject({ status: 404 });
    expect(await fails(student.edu.createQuiz({ title: "x", classId: cls.id, questions: [] }))).toMatchObject({ status: 403 });
  });

  it("plans, calendar, exports", async () => {
    const [set] = await student.edu.sets();
    const d = await student.edu.set(set!.id);
    const plan = await student.edu.plan(d.plans[0]!.id);
    const items = plan.items.map((i) => (i.id === "p2" ? { ...i, done: true } : i));
    expect((await student.edu.updatePlan(plan.id, { items })).items.find((i) => i.id === "p2")!.done).toBe(true);
    expect(await student.edu.planToCalendar(plan.id, "google")).toMatchObject({ ok: true, events: 2 });
    const deckId = d.decks[0]!.id;
    expect(await student.edu.exportText("deck", deckId, "csv")).toMatch(/^front,back,tags,kind\r\nPhotosynthesis,/);
    expect(await student.edu.exportText("deck", deckId, "anki")).toMatch(/^#separator:tab/);
    expect(await student.edu.exportText("deck", deckId, "md")).toContain("**Chloroplast**");
    expect(await student.edu.exportText("quiz", d.quizzes[0]!.id, "md", true)).toContain("**Answer:** a");
    expect(await student.edu.exportText("notes", d.notes[0]!.id, "html")).toMatch(/^<!doctype html>/);
    expect((await student.edu.exportPdf("quiz", d.quizzes[0]!.id)).printUrl).toMatch(/\/app\/learn\/print\/quiz\//);
    expect(await fails(student.edu.exportText("grades", d.quizzes[0]!.id, "csv"))).toMatchObject({ status: 404 });
  });
});

describe("edu mock: classes and grading", () => {
  let cls: { id: string };
  let assignment: Assignment;
  beforeAll(async () => {
    cls = (await teacher.edu.classes()).find((c) => c.name === "Period 3 Algebra")!;
    assignment = (await teacher.edu.assignments(cls.id))[0]!;
  });

  it("class view, members, join code, invites", async () => {
    const c = await teacher.edu.class(cls.id);
    expect(c).toMatchObject({ role: "teacher", joinCode: "ALG3P7KX", counts: { students: 6, assignments: 1 } });
    const members = await teacher.edu.members(cls.id);
    expect(members.filter((m) => m.role === "student")).toHaveLength(6);
    expect(members.some((m) => m.email === "student@hermes.test")).toBe(true);
    expect(await fails(student.edu.members(cls.id))).toMatchObject({ status: 403 });
    const invited = await teacher.edu.invite(cls.id, ["new.kid@students.test", "bad"]);
    expect(invited).toMatchObject({ invited: [expect.any(String)], pending: [], joinCode: "ALG3P7KX" });
    expect((await teacher.edu.members(cls.id)).find((m) => m.email === "new.kid@students.test")).toMatchObject({ userId: invited.invited[0], status: "invited" });
    await teacher.edu.removeMember(cls.id, invited.invited[0]!);
    // An account that is invited sees the class under its invites, and joins only when it accepts.
    expect(await student.edu.invites()).toEqual([]);
    const g = mk(); await g.signup("invited.kid@students.test", "password123", "Invited Kid");
    const guest = { c: g, edu: eduApi(g) };
    await teacher.edu.invite(cls.id, ["invited.kid@students.test"]);
    expect(await guest.edu.invites()).toMatchObject([{ classId: cls.id, name: "Period 3 Algebra", role: "student" }]);
    expect(await fails(guest.edu.class(cls.id))).toMatchObject({ status: 404 });
    expect(await guest.edu.answerInvite(cls.id, "accept")).toMatchObject({ id: cls.id, role: "student" });
    expect(await guest.edu.invites()).toEqual([]);
    expect(await fails(guest.edu.answerInvite(cls.id, "decline"))).toMatchObject({ status: 404 });
    expect((await teacher.edu.members(cls.id)).some((m) => m.email === "new.kid@students.test")).toBe(false);
    expect((await teacher.edu.updateClass(cls.id, { section: "P3A", policy: { tutorMode: "socratic" } })).policy.tutorMode).toBe("socratic");

    const kid = mk();
    await kid.signup("joiner@example.com", "password123", "Joiner");
    const kidEdu = eduApi(kid);
    expect(await fails(kidEdu.join("ZZZZZZZZ"))).toMatchObject({ status: 404, code: "bad_code" });
    expect(await kidEdu.join("alg3-p7kx")).toMatchObject({ name: "Period 3 Algebra", role: "student" });
    const { joinCode } = await teacher.edu.rotateJoinCode(cls.id);
    expect(joinCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(await fails(eduApi(mk()).classes())).toMatchObject({ status: 401 });

    const mine = await teacher.edu.createClass({ name: "Temp class" });
    expect(mine.joinCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    await teacher.edu.deleteClass(mine.id);
    expect(await fails(teacher.edu.class(mine.id))).toMatchObject({ status: 404 });
  });

  it("materials and assignment publishing (assigned event)", async () => {
    const m = await teacher.edu.addMaterial(cls.id, { title: "Slides", kind: "url", ref: "https://example.test/slides" });
    expect((await student.edu.materials(cls.id)).some((x) => x.id === m.id)).toBe(false);
    await teacher.edu.setMaterialPublished(m.id, true);
    expect((await student.edu.materials(cls.id)).some((x) => x.id === m.id)).toBe(true);

    const ws = frames(student.c);
    await ws.ready();
    const a = await teacher.edu.createAssignment(cls.id, { title: "Exit ticket", kind: "written", questions: [{ id: "e1", label: "1", prompt_md: "2x = 6?", points: 2 }] });
    expect(a).toMatchObject({ status: "draft", points: 2 });
    expect((await student.edu.assignments(cls.id)).some((x) => x.id === a.id)).toBe(false);
    expect(await fails(student.edu.assignment(a.id))).toMatchObject({ status: 404 });
    await teacher.edu.publishAssignment(a.id);
    await until(() => ws.got.some((f) => f.kind === "edu" && (f.body as EduEvent).type === "assigned"));
    expect(ws.got.find((f) => f.kind === "edu")!.body).toMatchObject({ type: "assigned", assignmentId: a.id, classId: cls.id });
    ws.close();
    expect((await teacher.edu.updateAssignment(a.id, { title: "Exit ticket 1" })).title).toBe("Exit ticket 1");
    const pdf = await teacher.edu.templatePdf(a.id);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect((await pdf.text()).startsWith("%PDF-1.4")).toBe(true);
    expect(await fails(student.edu.updateAssignment(a.id, { title: "x" }))).toMatchObject({ status: 403 });

    // Student submits typed work, then from the phone camera.
    const sub = await student.edu.submit(a.id, { textMd: "x = 3" });
    expect(sub).toMatchObject({ status: "submitted", studentName: "Maya Patel", total: null });
    expect(sub.grades).toBeUndefined();
    await teacher.edu.deleteAssignment(a.id);
  });

  it("submissions grid with page images behind signed blob URLs", async () => {
    const subs = (await teacher.edu.submissions(assignment.id)).filter((s) => s.status !== "missing"); // "joiner" joined above
    expect(subs).toHaveLength(6);
    expect(subs.map((s) => s.status).sort()).toEqual(["graded", "graded", "released", "reviewed", "submitted", "submitted"]);
    const page = subs[0]!.pages[0]!;
    expect(page.url).toMatch(/\/v1\/blobs\/edu\/.+\.png\?sig=.+&exp=\d+$/);
    const img = await fetch(page.url!);
    expect(img.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await img.arrayBuffer());
    expect(imageSize(bytes)).toEqual({ w: page.w, h: page.h });
    expect((await fetch(page.url!.replace(/sig=[^&]+/, "sig=bad"))).status).toBe(403);
    expect((await fetch(`${urls.apiUrl}/v1/blobs/${page.blob}`)).status).toBe(401);
    expect((await teacher.edu.blob(page.blob)).status).toBe(200);
    expect(await fails(student.edu.blob(page.blob))).toMatchObject({ status: 404 });
    const graded = subs.find((s) => s.status === "graded")!;
    expect(graded.grades!.every((g) => g.status === "ai" && g.score !== null && g.aiConfidence! > 0.7)).toBe(true);
    expect(graded.total).toBe(graded.grades!.reduce((t, g) => t + g.score!, 0));
  });

  it("rubric edits re-score every grade that uses the item", async () => {
    const rubric = await teacher.edu.rubric(assignment.id);
    expect(rubric).toHaveLength(8);
    const before = await teacher.edu.submissions(assignment.id);
    const setUp = rubric.find((r) => r.label === "Correct equation set up")!;
    const users = before.filter((s) => s.grades?.some((g) => g.appliedItems.includes(setUp.id)));
    const r = await teacher.edu.updateRubricItem(setUp.id, { points: 4 });
    expect(r.affected).toBe(users.length);
    const after = await teacher.edu.submissions(assignment.id);
    for (const s of users) {
      const q3 = after.find((x) => x.id === s.id)!.grades!.find((g) => g.questionId === "w3")!;
      const old = s.grades!.find((g) => g.questionId === "w3")!;
      expect(q3.score).toBe(Math.min(6, old.score! + 1));
    }
    await teacher.edu.updateRubricItem(setUp.id, { points: 3 });
    const put = await teacher.edu.putRubric(assignment.id, rubric.map(({ id, questionId, label, points, description, kind }) => ({ id, questionId, label, points, description, kind })));
    expect(put.map((x) => x.id)).toEqual(rubric.map((x) => x.id));
    expect(await fails(teacher.edu.putRubric(assignment.id, [{ questionId: "nope", label: "x", points: 1, description: "", kind: "credit" }]))).toMatchObject({ status: 400 });
    expect(await fails(student.edu.putRubric(assignment.id, []))).toMatchObject({ status: 403 });
  });

  it("grading job progresses with events, then approve, AI regrade and release", async () => {
    const ws = frames(teacher.c);
    await ws.ready();
    const job = await teacher.edu.grade(assignment.id);
    expect(job).toMatchObject({ status: "queued", total: 6, done: 0 });
    await until(() => ws.got.some((f) => f.kind === "edu" && (f.body as EduEvent & { status?: string }).status === "done"));
    const progress = ws.got.filter((f) => f.kind === "edu").map((f) => f.body as Extract<EduEvent, { type: "grading" }>);
    expect(progress.map((e) => e.done)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(progress.at(-1)).toMatchObject({ type: "grading", jobId: job.id, total: 6, status: "done" });
    ws.close();
    expect(await teacher.edu.gradingJob(job.id)).toMatchObject({ status: "done", done: 6 });
    expect(await fails(student.edu.gradingJob(job.id))).toMatchObject({ status: 404 });

    let subs = await teacher.edu.submissions(assignment.id);
    expect(subs.filter((s) => s.status === "graded")).toHaveLength(4);
    const target = subs.find((s) => s.status === "graded")!;
    const rubric = await teacher.edu.rubric(assignment.id);
    const q1 = target.grades!.find((g) => g.questionId === "w1")!;
    const arithmetic = rubric.find((r) => r.label === "Arithmetic error")!;
    const edited = await teacher.edu.updateQuestionGrade(q1.id, { appliedItems: [arithmetic.id], adjustments: [{ points: 0.5, reason: "Good method" }], feedbackMd: "Check 20 − 5.", status: "edited" });
    expect(edited).toMatchObject({ score: 3.5, status: "edited", feedbackMd: "Check 20 − 5." });
    expect(await fails(teacher.edu.updateQuestionGrade(q1.id, { appliedItems: [rubric.find((r) => r.questionId === "w2")!.id], status: "approved" }))).toMatchObject({ status: 400 });
    const re = await teacher.edu.regradeWithAi(target.grades!.find((g) => g.questionId === "w2")!.id);
    expect(re.status).toBe("ai");
    for (const g of target.grades!) if (g.questionId !== "w1") await teacher.edu.updateQuestionGrade(g.id, { status: "approved" });
    subs = await teacher.edu.submissions(assignment.id);
    expect(subs.find((s) => s.id === target.id)!.status).toBe("reviewed");

    const rel = await teacher.edu.release(assignment.id);
    expect(rel.released).toHaveLength(2); // the seeded reviewed one + this one
    expect((await teacher.edu.release(assignment.id, { submissionIds: [subs.find((s) => s.status === "graded")!.id] })).released).toHaveLength(1);
  });

  it("students see released grades and can ask for a regrade; teachers resolve it", async () => {
    const h = await student.edu.home();
    const cls2 = h.classes[0]!;
    const subs = await teacher.edu.submissions(assignment.id);
    const mine = subs.find((s) => s.studentName === "Maya Patel")!;
    const view: Submission = await student.edu.submission(mine.id);
    expect(view.status).toBe("released");
    expect(view.grades).toHaveLength(3);
    expect(view.total).toBe(mine.total);
    // The student's own row comes from the same route (contract §2.2), never anyone else's.
    expect((await student.edu.submissions(assignment.id)).map((s) => s.id)).toEqual([mine.id]);
    expect((await student.edu.rubric(assignment.id)).length).toBe(8);
    const other = subs.find((s) => s.studentName !== "Maya Patel")!;
    expect(await fails(student.edu.submission(other.id))).toMatchObject({ status: 404 });
    const feedback = await student.edu.exportText("feedback", mine.id, "md");
    expect(feedback).toContain("## Q1.");

    const ws = frames(teacher.c);
    await ws.ready();
    const rr = await student.edu.requestRegrade(mine.id, { questionId: "w2", message: "I wrote -1 for the intercept." });
    expect(rr.status).toBe("open");
    await until(() => ws.got.some((f) => f.kind === "edu" && (f.body as EduEvent).type === "regrade"));
    ws.close();
    expect((await teacher.edu.regradeRequests(cls2.id)).map((r) => r.id)).toContain(rr.id);
    expect(await fails(student.edu.regradeRequests(cls2.id))).toMatchObject({ status: 403 });
    expect(await teacher.edu.resolveRegrade(rr.id, { status: "resolved", responseMd: "You're right, +2." })).toMatchObject({ status: "resolved", responseMd: "You're right, +2." });
    expect(await fails(teacher.edu.requestRegrade(mine.id, { questionId: "w2", message: "x" }))).toMatchObject({ status: 403 });

    const csv = await teacher.edu.exportText("grades", assignment.id, "csv");
    expect(csv.split("\r\n")[0]).toBe("Student,Status,Late,Q1 (5),Q2 (4),Q3 (6),Total (15)");
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(7);
  });

  it("assignment quiz: answers only recorded for students, finish hands it in (auto-graded draft)", async () => {
    const qq = [{ id: "z1", kind: "numeric" as const, prompt_md: "2 + 2", answer: 4, points: 2 }, { id: "z2", kind: "numeric" as const, prompt_md: "3 * 3", answer: 9, points: 3 }];
    const quiz = await teacher.edu.createQuiz({ title: "Quick check", classId: cls.id, mode: "test", questions: qq });
    const a = await teacher.edu.createAssignment(cls.id, { title: "Quick check", kind: "quiz", quizId: quiz.id, questions: qq.map((x, i) => ({ id: x.id, label: String(i + 1), prompt_md: x.prompt_md, points: x.points })) });
    await teacher.edu.publishAssignment(a.id);
    const at = await student.edu.startAttempt(quiz.id);
    expect(await student.edu.answer(at.id, { questionId: "z1", response: "4" })).toEqual({ recorded: true, max: 2 });
    expect(await student.edu.answer(at.id, { questionId: "z2", response: "8" })).toEqual({ recorded: true, max: 3 });
    const fin = await student.edu.finishAttempt(at.id);
    expect(fin).toMatchObject({ submitted: true, max: 5 });
    const sub = (await teacher.edu.submissions(a.id)).find((x) => x.studentName === "Maya Patel")!;
    expect(sub).toMatchObject({ status: "graded", quizAttemptId: at.id, total: 2 });
    // The teacher's own attempt (preview) still gets feedback.
    const t = await teacher.edu.startAttempt(quiz.id);
    expect(await teacher.edu.answer(t.id, { questionId: "z1", response: "4" })).toMatchObject({ correct: true });
    await teacher.edu.deleteAssignment(a.id);
  });

  it("insights and practice", async () => {
    const ins = await teacher.edu.insights(cls.id);
    expect(ins.byQuestion.map((q) => q.questionId)).toEqual(["w1", "w2", "w3"]);
    expect(ins.byQuestion.every((q) => q.graded === 6)).toBe(true);
    expect(ins.byRubricItem).toHaveLength(8);
    expect(ins.usage.activeStudents).toBeGreaterThanOrEqual(6);
    expect(Array.isArray(ins.misconceptions) && Array.isArray(ins.reteach) && Array.isArray(ins.atRisk)).toBe(true);
    expect((await teacher.edu.assignPractice(cls.id, { topicKeys: ["Word problems"], studentIds: [], kind: "quiz" })).message).toMatch(/^Vixi is making a practice quiz/);
    expect(await fails(student.edu.insights(cls.id))).toMatchObject({ status: 403 });
  });

  it("bulk upload: split, match by filename, confirm", async () => {
    const a = await teacher.edu.createAssignment(cls.id, { title: "Quiz 2 (paper)", kind: "written", questions: [{ id: "p1", label: "1", prompt_md: "?", points: 3 }] });
    await teacher.edu.publishAssignment(a.id);
    const keys = ["Liam_Chen.png", "sofia-garcia.png", "unknown.png"].map((n, i) => server.edu.putBlob(server.userIdByEmail("teacher@hermes.test")!, worksheetPng(10 + i), "image/png", n));
    const { draft } = await teacher.edu.bulkUpload(a.id, { blobs: keys, split: "per_file", matchBy: "filename" });
    expect(draft.map((d) => [d.studentName, !!d.studentId])).toEqual([["Liam Chen", true], ["Sofia Garcia", true], ["unknown.png", false]]);
    const two = await teacher.edu.bulkUpload(a.id, { blobs: keys.slice(0, 2), split: "pages_per_student", pagesPerStudent: 2, matchBy: "name_box" });
    expect(two.draft).toHaveLength(1);
    expect(two.draft[0]!.pages).toHaveLength(2);
    const created = await teacher.edu.bulkConfirm(a.id, draft);
    expect(created.map((s) => s.source)).toEqual(["upload", "upload", "upload"]);
    const grid = await teacher.edu.submissions(a.id);
    expect(grid.filter((s) => s.status === "missing")).toHaveLength(grid.length - 3);
    expect(await fails(teacher.edu.bulkUpload(a.id, { blobs: ["edu/nope.png"], split: "per_file", matchBy: "filename" }))).toMatchObject({ status: 400 });
  });

  it("hand grading: a question with no grade yet gets one on the first edit (no AI pass)", async () => {
    const a = await teacher.edu.createAssignment(cls.id, { title: "Quiz 3 (paper)", kind: "written", questions: [{ id: "h1", label: "1", prompt_md: "?", points: 3 }] });
    await teacher.edu.publishAssignment(a.id);
    const key = server.edu.putBlob(server.userIdByEmail("teacher@hermes.test")!, worksheetPng(30), "image/png", "Liam_Chen.png");
    const { draft } = await teacher.edu.bulkUpload(a.id, { blobs: [key], split: "per_file", matchBy: "filename" });
    const [sub] = await teacher.edu.bulkConfirm(a.id, draft);
    const items = await teacher.edu.putRubric(a.id, [{ questionId: "h1", label: "Slip", points: -1, description: "", kind: "deduction" }]);
    expect(await fails(teacher.edu.gradeByHand(sub!.id, "nope", { status: "edited" }))).toMatchObject({ status: 404 });
    expect(await fails(student.edu.gradeByHand(sub!.id, "h1", { status: "edited" }))).toMatchObject({ status: 404 });
    const g = await teacher.edu.gradeByHand(sub!.id, "h1", { appliedItems: [items[0]!.id], status: "edited" });
    expect(g).toMatchObject({ questionId: "h1", score: 2, max: 3, status: "edited" });
    const again = await teacher.edu.gradeByHand(sub!.id, "h1", { appliedItems: [], status: "approved" });
    expect(again).toMatchObject({ id: g.id, score: 3, status: "approved" });
    const after = (await teacher.edu.submissions(a.id)).find((x) => x.id === sub!.id)!;
    expect(after.grades).toHaveLength(1);
    expect(after).toMatchObject({ total: 3, status: "reviewed" });
  });

  it("uploads: POST /blobs (image or PDF) feeds bulk matching by filename and student submissions", async () => {
    const png = worksheetPng(31);
    const up = await teacher.edu.uploadBlob(new Uint8Array(png).buffer, "image/png", "Ethan_Brown.png");
    expect(up).toMatchObject({ mime: "image/png", bytes: png.length, w: 340, h: 440 });
    expect(up.key).toMatch(/^edu\/.+\.png$/);
    expect((await fetch(up.url)).status).toBe(200);
    const pdf = await teacher.edu.uploadBlob(new TextEncoder().encode("%PDF-1.4 scan").buffer as ArrayBuffer, "application/pdf", "class-scan.pdf");
    expect(pdf).toMatchObject({ mime: "application/pdf", w: null, h: null });
    expect(await fails(teacher.edu.uploadBlob(new TextEncoder().encode("hi").buffer as ArrayBuffer, "text/plain"))).toMatchObject({ status: 415 });
    const a = await teacher.edu.createAssignment(cls.id, { title: "Uploads", kind: "written", questions: [{ id: "u1", label: "1", prompt_md: "?", points: 2 }] });
    await teacher.edu.publishAssignment(a.id);
    const { draft } = await teacher.edu.bulkUpload(a.id, { blobs: [up.key], split: "per_file", matchBy: "filename" });
    expect(draft[0]).toMatchObject({ studentName: "Ethan Brown" });
    // Students list their own submission on each assignment of the class.
    const mine = await student.edu.uploadBlob(new Uint8Array(png).buffer, "image/png", "page1.png");
    const s = await student.edu.submit(a.id, { pages: [{ blob: mine.key, questionIds: ["u1"] }] });
    const listed = (await student.edu.assignments(cls.id)).find((x) => x.id === a.id)!;
    expect(listed.submission).toEqual({ id: s.id, status: "submitted", total: null, late: false });
    expect(await fails(student.edu.rubric(a.id))).toMatchObject({ status: 403 });
    expect((await teacher.edu.assignments(cls.id)).every((x) => !("submission" in x))).toBe(true);
    // Someone else's blob can't be submitted.
    expect(await fails(student.edu.submit(a.id, { pages: [{ blob: up.key, questionIds: [] }] }))).toMatchObject({ status: 400 });
  });

  it("grades carry rubric-item anchors; teachers can move pins, and unapplied items lose theirs", async () => {
    const a = await teacher.edu.createAssignment(cls.id, { title: "Anchors", kind: "written", questions: [{ id: "x1", label: "1", prompt_md: "?", points: 4, region: { page: 1, box: [0.05, 0.2, 0.9, 0.3] } }] });
    await teacher.edu.publishAssignment(a.id);
    const [credit] = await teacher.edu.putRubric(a.id, [{ questionId: "x1", label: "Correct", points: 4, description: "", kind: "credit" }]);
    const blob = server.edu.putBlob(server.userIdByEmail("teacher@hermes.test")!, worksheetPng(41), "image/png", "Noah_Williams.png");
    const { draft } = await teacher.edu.bulkUpload(a.id, { blobs: [blob], split: "per_file", matchBy: "filename" });
    const [sub] = await teacher.edu.bulkConfirm(a.id, draft);
    const job = await teacher.edu.grade(a.id, { submissionIds: [sub!.id] });
    await until(async () => (await teacher.edu.gradingJob(job.id)).status === "done");
    const g = (await teacher.edu.submissions(a.id)).find((x) => x.id === sub!.id)!.grades![0]!;
    expect(g.appliedItems).toEqual([credit!.id]);
    expect(g.anchors).toHaveLength(1);
    const [x, y] = g.anchors![0]!.box;
    expect(x).toBeGreaterThanOrEqual(0.05); expect(y).toBeGreaterThanOrEqual(0.2); expect(y).toBeLessThanOrEqual(0.94);
    const moved = await teacher.edu.updateQuestionGrade(g.id, { anchors: [{ itemId: credit!.id, page: 1, box: [0.5, 0.5, 0.2, 0.05] }], status: "edited" });
    expect(moved.anchors).toEqual([{ itemId: credit!.id, page: 1, box: [0.5, 0.5, 0.2, 0.05] }]);
    const cleared = await teacher.edu.updateQuestionGrade(g.id, { appliedItems: [], status: "edited" });
    expect(cleared.anchors).toEqual([]);
    expect(cleared.score).toBe(0);
  });

  it("agent API (/internal/edu): grade → poll the job with a summary, bulk proposal → confirm, reads, mistakes", async () => {
    const api = <T,>(path: string, init: RequestInit & { json?: unknown } = {}) => teacher.c.request<T>("api", path, init);
    const a = await teacher.edu.createAssignment(cls.id, { title: "Agent scan", kind: "written", questions: [{ id: "g1", label: "1", prompt_md: "?", points: 5 }] });
    await teacher.edu.publishAssignment(a.id);
    await teacher.edu.putRubric(a.id, [{ questionId: "g1", label: "Shows work", points: 5, description: "", kind: "credit" }]);
    const tid = server.userIdByEmail("teacher@hermes.test")!;
    const keys = ["Ava_Johnson.png", "nobody.png"].map((n, i) => server.edu.putBlob(tid, worksheetPng(60 + i), "image/png", n));
    const prop = await api<InternalBulkProposal>("/internal/edu/submissions/bulk", { method: "POST", json: { assignmentId: a.id, files: keys.map((k) => ({ blob: k })), split: "per_file", matchBy: "filename" } });
    expect(prop).toMatchObject({ matched: 1, unmatched: 1, allMatched: false, assignment: { id: a.id, title: "Agent scan" }, cardMarkdown: `[Agent scan](tavix-assignment:${a.id})` });
    expect(prop.roster.length).toBeGreaterThan(1);
    const conf = await api<InternalBulkConfirmed>("/internal/edu/submissions/bulk/confirm", { method: "POST", json: { assignmentId: a.id, draft: prop.draft } });
    expect(conf).toMatchObject({ unmatched: 1 });
    expect(conf.submissions).toHaveLength(2);
    const started = await api<InternalGradingJob>("/internal/edu/grade", { method: "POST", json: { assignmentId: a.id, submissionIds: conf.submissions.map((x) => x.id) } });
    expect(started).toMatchObject({ job: { assignmentId: a.id, total: 2 }, assignment: { id: a.id } });
    expect(started.job.id).toBe(started.jobId);
    let polled = await api<InternalGradingJob>(`/internal/edu/grading-jobs/${started.jobId}`);
    await until(async () => (polled = await api<InternalGradingJob>(`/internal/edu/grading-jobs/${started.jobId}`)).job.status === "done");
    expect(polled.summary).toMatchObject({ submissions: 2, graded: 2, maxPoints: 5, lowConfidence: 0 });
    expect(polled.summary!.avgScore).toBeGreaterThan(0);
    expect(polled.summary!.topItems[0]).toMatchObject({ label: "Shows work", kind: "credit" });
    expect(await fails(student.c.request("api", `/internal/edu/grading-jobs/${started.jobId}`))).toMatchObject({ status: 404 });
    // reads by id (export_pdf) and mistakes (from_mistakes)
    const [set] = await student.edu.sets();
    const d = await student.edu.set(set!.id);
    const quiz = await student.c.request<{ questions: Array<{ answer?: unknown }>; hasKey: boolean }>("api", `/internal/edu/quizzes/${d.quizzes[0]!.id}`);
    expect(quiz.hasKey).toBe(true);
    expect(quiz.questions[0]!.answer).toBeDefined();
    expect((await student.c.request<{ id: string }>("api", `/internal/edu/sets/${set!.id}`)).id).toBe(set!.id);
    expect(await fails(teacher.c.request("api", `/internal/edu/sets/${set!.id}`))).toMatchObject({ status: 404 });
    const q = await student.edu.quiz(d.quizzes[0]!.id);
    const att = await student.edu.startAttempt(q.id);
    const first = q.questions[0]!;
    await student.edu.answer(att.id, { questionId: first.id, response: first.kind === "mcq" ? "zz" : "definitely wrong" });
    const ms = await student.c.request<EduMistakes>("api", `/internal/edu/mistakes?setId=${set!.id}&limit=5`);
    expect(ms.mistakes.some((x) => x.questionId === first.id && x.quizId === q.id && x.expected !== null)).toBe(true);
    expect(Array.isArray(ms.cards)).toBe(true);
    expect(await fails(student.c.request("api", "/internal/edu/mistakes?limit=0"))).toMatchObject({ status: 400 });
  });

  it("LMS status follows the canvas connection", async () => {
    const t2 = await as("demo@hermes.test", "demo-password");
    expect((await t2.edu.lmsStatus()).canvas).toEqual({ connected: false, host: null });
    const start = await t2.c.startConnection("canvas");
    expect(start.kind).toBe("secret");
    await t2.c.request("api", `/v1/credential-requests/${(start as { requestId: string }).requestId}/fulfil`, { method: "POST", json: { values: { domain: "school.instructure.com", token: "mock-canvas-token" } } });
    expect((await t2.edu.lmsStatus()).canvas.connected).toBe(true);
  });

  it("LMS and school endpoints", async () => {
    expect(await teacher.edu.lmsStatus()).toEqual({ classroom: { connected: false, missingScopes: expect.arrayContaining(["classroom.courses.readonly"]) }, canvas: { connected: false, host: null } });
    server.edu.setLms(server.userIdByEmail("teacher@hermes.test")!, { classroom: true });
    expect((await teacher.edu.lmsStatus()).classroom).toEqual({ connected: true, missingScopes: [] });
    const courses = await teacher.edu.lmsCourses("classroom");
    expect(courses[0]!.id).toBe("c-alg3");
    expect((await teacher.edu.lmsCourses("canvas"))[0]!.id).toBe("101");
    const temp = await teacher.edu.createClass({ name: "LMS class" });
    expect(await fails(teacher.edu.lmsSync(temp.id, ["roster"]))).toMatchObject({ status: 409, code: "not_linked" });
    expect((await teacher.edu.lmsLink(temp.id, { provider: "classroom", courseId: "c-alg3" })).lms).toMatchObject({ provider: "classroom", courseId: "c-alg3" });
    expect((await teacher.edu.lmsSync(temp.id, ["roster", "coursework"])).runs.map((r) => r.kind)).toEqual(["roster", "coursework"]);
    expect(await fails(teacher.edu.school())).toMatchObject({ status: 403, code: "forbidden" });
  });
});

describe("edu mock: phone capture", () => {
  it("laptop session → phone uploads → events → consume → submit", async () => {
    const edu = student.edu;
    const ws = frames(student.c);
    await ws.ready();
    const assignment = (await edu.home()).assignmentsDue[0]!;
    const cap = await edu.createCapture({ kind: "submission", id: assignment.id });
    expect(cap.url).toBe(`http://localhost:3000/c/${cap.token}`);
    expect(cap.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const phone = eduApi(mk());
    expect(await phone.capturePublic(cap.token)).toMatchObject({ targetLabel: "Assignment: Linear Equations Worksheet", count: 0, max: 30 });
    const png = grayPng(4, 3, new Uint8Array(12).fill(200));
    const { itemId } = await phone.captureUpload(cap.token, new Uint8Array(png), "image/png");
    const second = await phone.captureUpload(cap.token, new Uint8Array(png), "image/png");
    await until(() => ws.got.filter((f) => f.kind === "capture").length >= 2);
    const ev = ws.got.find((f) => f.kind === "capture")!.body as CaptureEvent;
    expect(ev).toMatchObject({ sessionId: cap.id, type: "item", item: { id: itemId, w: 4, h: 3 } });
    expect((await fetch(ev.item!.url)).status).toBe(200);
    await phone.captureDelete(cap.token, second.itemId);
    await phone.captureDone(cap.token);
    await until(() => ws.got.some((f) => f.kind === "capture" && (f.body as CaptureEvent).type === "done"));
    expect(ws.got.some((f) => f.kind === "capture" && (f.body as CaptureEvent).type === "deleted")).toBe(true);
    expect(await fails(phone.captureUpload(cap.token, new Uint8Array([1, 2]), "application/pdf"))).toMatchObject({ status: 415 });
    expect(await fails(phone.capturePublic("nope"))).toMatchObject({ status: 404 });

    const session = await edu.capture(cap.id);
    expect(session.items.map((i) => i.id)).toEqual([itemId]);
    expect((await edu.consumeCapture(cap.id, [itemId])).blobs).toEqual([session.items[0]!.blob]);
    expect(await fails(edu.consumeCapture(cap.id, ["nope"]))).toMatchObject({ status: 400 });
    expect(await fails(teacher.edu.capture(cap.id))).toMatchObject({ status: 404 });

    // The seeded worksheet is already released; a fresh assignment takes the capture.
    const cls = (await teacher.edu.classes()).find((c) => c.name === "Period 3 Algebra")!;
    const a = await teacher.edu.createAssignment(cls.id, { title: "Homework 3", kind: "written", questions: [{ id: "h1", label: "1", prompt_md: "?", points: 1 }] });
    await teacher.edu.publishAssignment(a.id);
    const sub = await edu.submit(a.id, { captureSessionId: cap.id });
    expect(sub).toMatchObject({ source: "capture", status: "submitted" });
    expect(sub.pages).toHaveLength(1);
    expect(await fails(edu.submit(a.id, {}))).toMatchObject({ status: 400 });

    await edu.closeCapture(cap.id);
    await until(() => ws.got.some((f) => f.kind === "capture" && (f.body as CaptureEvent).type === "closed"));
    expect(await fails(phone.captureUpload(cap.token, new Uint8Array(png), "image/png"))).toMatchObject({ status: 410, code: "capture_closed" });
    expect((await phone.capturePublic(cap.token)).count).toBe(1);
    ws.close();
  });
});

describe("edu mock: chat scenarios", () => {
  it("make me flashcards on photosynthesis → deck link", async () => {
    const { text, tools } = await chatText(student.c, "make me flashcards on photosynthesis");
    expect(tools).toEqual(["study_search", "make_flashcards"]);
    const [link] = findEduLinks(text);
    expect(link).toMatchObject({ label: "Photosynthesis deck", kind: "deck" });
    expect((await student.edu.deck(link!.id)).cards).toHaveLength(12);
    expect(text).not.toMatch(/hermes/i);
  });
  it("quiz me on derivatives → quiz link with math answers checked", async () => {
    const { text } = await chatText(student.c, "Quiz me on derivatives");
    const [link] = findEduLinks(text);
    expect(link!.kind).toBe("quiz");
    const { id } = await student.edu.startAttempt(link!.id);
    expect((await student.edu.answer(id, { questionId: "d6", response: "4(2x+1)" })).correct).toBe(true);
  });
  it("graph y = a sin(bx) → a valid graph block with sliders", async () => {
    const { text, tools } = await chatText(student.c, "graph y = a sin(bx)");
    expect(tools).toEqual(["graph"]);
    const [block] = findGraphBlocks(text);
    const parsed = parseGraphSpec(block!.body);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.spec.sliders!.map((s) => s.name)).toEqual(["a", "b"]);
  });
  it("make a practice test → test link (timed, key hidden while answering)", async () => {
    const { text } = await chatText(student.c, "make a practice test");
    const [link] = findEduLinks(text);
    expect(link!.kind).toBe("test");
    const q = await student.edu.quiz(link!.id);
    expect(q).toMatchObject({ mode: "test", timeLimitSec: 1200 });
  });
  it("grade these worksheets → tool events, summary after the job, assignment link", async () => {
    const t = await as("teacher@hermes.test", "teacher-password");
    // Two fresh submissions to grade.
    const cls = (await t.edu.classes()).find((c) => c.name === "Period 3 Algebra")!;
    const a = await t.edu.createAssignment(cls.id, { title: "Worksheet 4", kind: "written", questions: [{ id: "k1", label: "1", prompt_md: "?", points: 4 }] });
    await t.edu.putRubric(a.id, [{ questionId: "k1", label: "Sign error", points: -1, description: "", kind: "deduction" }]);
    await t.edu.publishAssignment(a.id);
    const keys = ["Liam_Chen.png", "Ava_Johnson.png"].map((n, i) => server.edu.putBlob(server.userIdByEmail("teacher@hermes.test")!, worksheetPng(20 + i), "image/png", n));
    await t.edu.bulkConfirm(a.id, (await t.edu.bulkUpload(a.id, { blobs: keys, split: "per_file", matchBy: "filename" })).draft);
    const { text, tools } = await chatText(t.c, "grade these worksheets");
    expect(tools).toEqual(["grade_submissions"]);
    expect(text).toMatch(/^I graded \*\*\d+ worksheets?\*\*/);
    const [link] = findEduLinks(text);
    expect(link!.kind).toBe("assignment");
    const graded = await t.edu.submissions(link!.id);
    expect(graded.filter((s) => s.status === "submitted")).toHaveLength(0);
  });
  it("a new teacher without a class gets a demo class to grade", async () => {
    const c = mk();
    await c.signup("newteacher@example.com", "password123", "New Teacher");
    await new Promise((r) => setTimeout(r, 120));
    const { text } = await chatText(c, "please grade these 3 worksheets");
    const [link] = findEduLinks(text);
    expect((await eduApi(c).assignment(link!.id)).title).toBe("Linear Equations Worksheet");
  });
  it("use my phone camera → capture link", async () => {
    const { text } = await chatText(student.c, "use my phone camera");
    const token = /\/c\/([A-Za-z0-9_-]{43})/.exec(text)![1]!;
    expect((await eduApi(mk()).capturePublic(token)).targetLabel).toBe("Your chat");
  });
});

describe("edu mock: schools", () => {
  let admin: { c: HermesClient; edu: EduApi };
  let rivera: { c: HermesClient; edu: EduApi };
  beforeAll(async () => {
    admin = await as("admin@hermes.test", "admin-password");
    rivera = await as("rivera@hermes.test", "teacher-password");
  });

  it("only school admins open the console", async () => {
    const o = await admin.edu.school();
    expect(o.org).toMatchObject({ name: "Lakeview High", kind: "school" });
    expect(o.role).toBe("school_admin");
    expect(o.counts).toMatchObject({ classes: 3, teachers: 2, guardians: 1, admins: 1, under13: 1 });
    expect(o.counts.students).toBeGreaterThanOrEqual(10);
    expect(o.usage.weeklyActive).toBeGreaterThan(5);
    expect(o.usage.studyMinutes).toBeGreaterThan(0);
    expect(o.usage.gradingTurnaroundHours).toBeGreaterThan(0);
    expect(o.usage.daily).toHaveLength(7);
    expect(o.usage.byTool.length).toBeGreaterThan(2);
    expect(o.lms.classroom).toEqual({ domain: "lakeview.edu", linkedClasses: 1 });
    expect((await admin.edu.orgCurrent()).org.kind).toBe("school");
    // A teacher in the school, and a teacher with no org, are refused.
    expect(await fails(rivera.edu.school())).toMatchObject({ status: 403, code: "forbidden" });
    expect(await fails(rivera.edu.updateSchoolPolicy({ guardiansEnabled: false }))).toMatchObject({ status: 403 });
    expect(await fails(teacher.edu.schoolClasses())).toMatchObject({ status: 403, code: "forbidden" });
    expect(await fails(student.edu.guardians())).toMatchObject({ status: 403 });
  });

  it("classes, teachers and students (search, under 13, role change)", async () => {
    const classes = await admin.edu.schoolClasses();
    expect(classes.map((c) => c.name)).toEqual(["Biology 10", "Chemistry", "World History"]);
    expect(classes[0]!.teacher?.name).toBe("Elena Rivera");
    const teachers = await admin.edu.schoolPeople("teachers");
    expect(teachers.map((t) => [t.name, t.classes])).toEqual([["Elena Rivera", 2], ["James Okafor", 1]]);
    const found = await admin.edu.schoolPeople("students", "noah");
    expect(found.map((x) => x.name)).toEqual(["Noah Kim"]);
    const flipped = await admin.edu.setUnder13(found[0]!.userId, true);
    expect(flipped).toMatchObject({ name: "Noah Kim", under13: true });
    expect((await admin.edu.school()).counts.under13).toBe(2);
    await admin.edu.setUnder13(found[0]!.userId, false);
    expect(await fails(admin.edu.setUnder13("nobody", true))).toMatchObject({ status: 404 });
    await admin.edu.setSchoolRole(found[0]!.userId, "teacher");
    expect((await admin.edu.schoolPeople("teachers")).some((t) => t.name === "Noah Kim")).toBe(true);
    await admin.edu.setSchoolRole(found[0]!.userId, "student");
    const audit = await admin.edu.schoolAudit(20);
    expect(audit.some((a) => a.action === "edu.school.student.under13")).toBe(true);
    expect(audit.some((a) => a.action === "edu.release")).toBe(true);
  });

  it("locks propagate to existing classes and refuse looser class policies", async () => {
    const bio = (await rivera.edu.classes()).find((c) => c.name === "Biology 10")!;
    expect(bio).toMatchObject({ orgId: expect.any(String), locks: {}, policy: { tutorMode: "student_choice" } });
    const { policy } = await admin.edu.updateSchoolPolicy({ defaults: { tutorMode: "socratic" }, locks: { tutorMode: true } });
    expect(policy).toMatchObject({ defaults: { tutorMode: "socratic", allowFinalAnswers: true }, locks: { tutorMode: true, allowFinalAnswers: false }, guardiansEnabled: true });
    const after = await rivera.edu.class(bio.id);
    expect(after.policy.tutorMode).toBe("socratic");
    expect(after.locks).toEqual({ tutorMode: true });
    expect(await fails(rivera.edu.updateClass(bio.id, { policy: { tutorMode: "explain" } }))).toMatchObject({ status: 403, code: "policy_locked" });
    expect((await rivera.edu.updateClass(bio.id, { policy: { tutorMode: "socratic", allowFinalAnswers: false } })).policy).toMatchObject({ tutorMode: "socratic", allowFinalAnswers: false });
    const fresh = await rivera.edu.createClass({ name: "Biology 10 (P6)", policy: { tutorMode: "cram" } });
    expect(fresh).toMatchObject({ orgId: bio.orgId, policy: { tutorMode: "socratic" }, locks: { tutorMode: true } });
    expect((await admin.edu.schoolClasses()).find((c) => c.id === bio.id)!.locks).toEqual({ tutorMode: true });
    const entry = (await admin.edu.schoolAudit(5))[0]!;
    expect(entry).toMatchObject({ action: "edu.school.policy", meta: { changed: ["defaults.tutorMode", "locks.tutorMode"] } });
    // Unlocking frees the class again.
    await admin.edu.updateSchoolPolicy({ locks: { tutorMode: false } });
    expect((await rivera.edu.updateClass(bio.id, { policy: { tutorMode: "explain" } })).policy.tutorMode).toBe("explain");
    // A teacher outside any school keeps plain classes.
    expect((await teacher.edu.createClass({ name: "Solo" }))).toMatchObject({ orgId: null, locks: {} });
  });

  it("guardians: invite, resend, preview, verify, summary, remove", async () => {
    const links = await admin.edu.guardians();
    expect(links).toHaveLength(1);
    await admin.edu.updateSchoolPolicy({ guardiansEnabled: false });
    const [noah] = await admin.edu.schoolPeople("students", "noah");
    expect(await fails(admin.edu.addGuardian(noah!.userId, "kim.family@example.com"))).toMatchObject({ status: 409, code: "conflict" });
    await admin.edu.updateSchoolPolicy({ guardiansEnabled: true });
    const g = await admin.edu.addGuardian(noah!.userId, "kim.family@example.com");
    expect(g).toMatchObject({ studentName: "Noah Kim", guardianEmail: "kim.family@example.com", status: "invited" });
    expect(await fails(admin.edu.addGuardian(noah!.userId, "kim.family@example.com"))).toMatchObject({ status: 409 });
    expect((await admin.edu.resendGuardian(g.id)).status).toBe("invited");
    const preview = await admin.edu.guardianDigestPreview(g.id);
    expect(preview).toMatchObject({ studentName: "Noah Kim", schoolName: "Lakeview High" });
    expect(preview.released.length + preview.due.length).toBeGreaterThan(0);
    const token = server.edu.guardianToken("kim.family@example.com")!;
    const verified = await student.edu.verifyGuardian(token);
    expect(verified).toMatchObject({ status: "verified", guardianUserId: server.userIdByEmail("student@hermes.test") });
    expect((await student.edu.guardianSummary()).map((d) => d.studentName)).toEqual(["Noah Kim"]);
    expect(await fails(student.edu.verifyGuardian("nope"))).toMatchObject({ status: 404 });
    await admin.edu.removeGuardian(g.id);
    expect(await student.edu.guardianSummary()).toEqual([]);
    expect((await admin.edu.schoolPeople("students", "noah"))[0]!.guardians).toBe(1); // the seeded link stays
  });

  it("export, and a new school from the set-up flow", async () => {
    const ex = await admin.edu.schoolExport() as { org: { name: string }; classes: unknown[]; people: unknown[]; guardians: unknown[]; policy: unknown };
    expect(ex.org.name).toBe("Lakeview High");
    expect(ex.classes.length).toBeGreaterThanOrEqual(3);
    expect(ex.people.length).toBeGreaterThan(10);
    const demo = await as("demo@hermes.test", "demo-password");
    const cur = await demo.edu.createSchool("Hillside Middle", "hillside.edu");
    expect(cur).toMatchObject({ org: { name: "Hillside Middle", kind: "school" }, membership: { role: "owner" } });
    expect(cur.permissions).toContain("edu.school.admin");
    const o = await demo.edu.school();
    expect(o.counts).toMatchObject({ classes: 0, teachers: 0, students: 0 });
    const c = await demo.edu.createClass({ name: "Homeroom" });
    expect(c.orgId).toBe(cur.org.id);
    expect((await demo.edu.schoolClasses()).map((x) => x.name)).toEqual(["Homeroom"]);
  });
});

describe("edu mock: learner profile", () => {
  it("GET defaults, PATCH merges, onboarded flag, validation, per user", async () => {
    const c = mk();
    await c.signup("profile@example.com", "password123", "Pat Profile");
    const e = eduApi(c);
    expect(await e.profile()).toEqual({ role: null, level: null, subjects: [], under13: false, onboardedAt: null, updatedAt: null });
    expect(await e.updateProfile({ role: "teacher", subjects: ["Math", "Math"] })).toMatchObject({ role: "teacher", subjects: ["Math"], onboardedAt: null });
    const done = await e.updateProfile({ onboarded: true });
    expect(done.role).toBe("teacher");
    expect(typeof done.onboardedAt).toBe("string");
    expect((await fails(e.updateProfile({ role: "principal" } as never))).status).toBe(400);
    expect((await student.edu.profile()).role).toBeNull();
  });
});

describe("edu mock: personal only (classes off)", () => {
  const off = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 1, gradingMs: 200 });
  let offUrls: { apiUrl: string; edgeUrl: string };
  let n = 200;
  const login = async (email: string, password: string) => {
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(n++));
    const c = new HermesClient({ ...offUrls, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "web" }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket });
    await c.login(email, password);
    return { c, edu: eduApi(c) };
  };
  let t: { c: HermesClient; edu: EduApi };
  let s: { c: HermesClient; edu: EduApi };
  beforeAll(async () => {
    offUrls = await off.start();
    t = await login("teacher@hermes.test", "teacher-password");
    s = await login("student@hermes.test", "student-password");
  });
  afterAll(async () => { await off.stop(); });
  const raw = (path: string, init: RequestInit = {}) => fetch(`${offUrls.apiUrl}${path}`, init);

  it("config says classes are off; personal classes and school orgs are 403 schools_only; seeded classes still read", async () => {
    const SCHOOLS_ONLY = { status: 403, code: "schools_only", message: "Classes are part of Vixi AI for schools. Contact our team to set one up for your school." };
    expect((await (await raw("/v1/config")).json()).features.eduClasses).toBe(false);
    expect((await (await fetch(`${urls.apiUrl}/v1/config`)).json()).features.eduClasses).toBe(true);
    expect(await fails(t.edu.createClass({ name: "Nope" }))).toMatchObject({ ...SCHOOLS_ONLY, details: { contactPath: "/for/schools" } });
    expect(await fails(s.edu.join("ALG3P7KX"))).toMatchObject(SCHOOLS_ONLY);
    expect(await fails(s.edu.join("ZZZZZZZZ"))).toMatchObject({ status: 404, code: "bad_code" });
    const [cls] = await t.edu.classes();
    expect(cls?.name).toBe("Period 3 Algebra");
    expect(await fails(t.edu.invite(cls!.id, ["x@example.com"]))).toMatchObject(SCHOOLS_ONLY);
    expect(await fails(t.edu.rotateJoinCode(cls!.id))).toMatchObject(SCHOOLS_ONLY);
    expect((await t.edu.assignments(cls!.id)).length).toBeGreaterThan(0);
    const demo = await login("demo@hermes.test", "demo-password");
    expect(await fails(demo.edu.createSchool("Hillside Middle"))).toMatchObject(SCHOOLS_ONLY);
  });

  it("a provisioned school's teachers create classes and students join them with classes off", async () => {
    const rivera = await login("rivera@hermes.test", "teacher-password");
    const c = await rivera.edu.createClass({ name: "Geometry" });
    expect(c.orgId).toBeTruthy();
    const joined = await s.edu.join(c.joinCode!);
    expect(joined).toMatchObject({ id: c.id, role: "student" });
  });

  it("personal batch: create, bulk by name box (no roster), confirm, grade, summary, CSV, feedback PDFs; release is 409; others 404", async () => {
    const b = await t.edu.createBatch({ title: "Fractions quiz", kind: "written", questions: [{ id: "q1", label: "1", prompt_md: "1/2 + 1/4", points: 4 }, { id: "q2", label: "2", prompt_md: "3/4 - 1/2", points: 6 }] });
    expect(b).toMatchObject({ classId: null, status: "published", points: 10, counts: { submissions: 0, graded: 0, approved: 0 } });
    await t.edu.putRubric(b.id, [{ questionId: "q1", label: "Wrong denominator", points: -2, kind: "deduction", description: "" }, { questionId: "q2", label: "Arithmetic slip", points: -1, kind: "deduction", description: "" }]);
    const keys = [];
    for (let i = 0; i < 3; i++) keys.push((await t.edu.uploadBlob(new Uint8Array(worksheetPng(i + 1)).buffer as ArrayBuffer, "image/png", `scan_${i}.png`)).key);
    const { draft } = await t.edu.bulkUpload(b.id, { blobs: keys, split: "per_file", matchBy: "name_box" });
    expect(draft.map((d) => d.studentId)).toEqual([null, null, null]);
    expect(draft.map((d) => d.studentName)).toEqual(["Ava Chen", "Liam Patel", "Sofia Garcia"]);
    const byFile = await t.edu.bulkUpload(b.id, { blobs: [(await t.edu.uploadBlob(new Uint8Array(worksheetPng(9)).buffer as ArrayBuffer, "image/png", "noah_kim_worksheet.png")).key], split: "per_file", matchBy: "filename" });
    expect(byFile.draft[0]!.studentName).toBe("Noah Kim");
    const subs = await t.edu.bulkConfirm(b.id, draft);
    expect(subs).toHaveLength(3);
    const job = await t.edu.grade(b.id);
    await until(async () => (await t.edu.gradingJob(job.id)).status === "done");
    const sum = await t.edu.batchSummary(b.id);
    expect(sum.stats).toMatchObject({ graded: 3, total: 3 });
    expect(sum.stats.mean).not.toBeNull();
    expect(sum.rows.map((r) => r.studentName)).toEqual(["Ava Chen", "Liam Patel", "Sofia Garcia"]);
    expect(sum.rows[0]).toMatchObject({ max: 10, status: "graded", flagged: false });
    expect(sum.lms).toBeUndefined();
    const list = await t.edu.batches();
    expect(list[0]).toMatchObject({ id: b.id, counts: { submissions: 3, graded: 3, approved: 0 } });
    const csv = await t.edu.gradesCsv(b.id);
    expect(csv.split("\n")[0]).toBe("student,1,2,total");
    expect(csv.split("\n")).toHaveLength(5);
    const pdf = await t.edu.feedbackPdf({ assignmentId: b.id });
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect((await pdf.text()).startsWith("%PDF-")).toBe(true);
    expect((await t.edu.feedbackPdf({ submissionId: subs[0]!.id })).status).toBe(200);
    expect(await fails(t.edu.release(b.id))).toMatchObject({ status: 409, code: "conflict" });
    expect(await fails(s.edu.assignment(b.id))).toMatchObject({ status: 404 });
    expect(await fails(s.edu.batchSummary(b.id))).toMatchObject({ status: 404 });
    expect(await fails(t.edu.passback(b.id))).toMatchObject({ status: 409, code: "not_in_lms" });
  });

  it("LMS via own login: work list, import (idempotent), grade, review, pass back (recorded by the test hook)", async () => {
    await raw("/__mock/edu/passbacks", { method: "DELETE" });
    const [course] = await t.edu.lmsCourses("canvas");
    const work = await t.edu.lmsWork("canvas", course!.id);
    expect(work[0]).toMatchObject({ title: "Quadratics quiz", maxPoints: 10, submissionCount: 6, passback: true });
    expect(await fails(t.edu.lmsWork("canvas", "nope"))).toMatchObject({ status: 404 });
    const b = await t.edu.lmsImport("canvas", { courseId: course!.id, workId: work[0]!.id });
    expect(b).toMatchObject({ classId: null, counts: { submissions: 6 }, lms: { provider: "canvas", courseId: course!.id, assignmentId: work[0]!.id, passback: true, origin: "lms" } });
    expect((await t.edu.lmsImport("canvas", { courseId: course!.id, workId: work[0]!.id })).id).toBe(b.id);
    const subs = await t.edu.submissions(b.id);
    expect(subs).toHaveLength(6);
    expect(subs.every((x) => x.source === "canvas" && x.studentId === null)).toBe(true);
    await t.edu.putRubric(b.id, [{ questionId: "q1", label: "Sign error", points: -2, kind: "deduction", description: "" }]);
    const job = await t.edu.grade(b.id);
    await until(async () => (await t.edu.gradingJob(job.id)).status === "done");
    const graded = await t.edu.submissions(b.id);
    const first = graded.find((x) => x.studentName === "Ava Chen")!;
    await t.edu.updateQuestionGrade(first.grades![0]!.id, { status: "approved", feedbackMd: "Nice factoring." });
    const notReviewed = graded.find((x) => x.studentName === "Liam Patel")!;
    const r = await t.edu.passback(b.id, { submissionIds: [first.id, notReviewed.id] });
    expect(r).toEqual({ sent: 1, failed: [{ submissionId: notReviewed.id, error: "not_reviewed" }] });
    const sent = await (await raw("/__mock/edu/passbacks")).json();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ provider: "canvas", courseId: course!.id, workId: work[0]!.id, submissionId: first.id, comment: "Nice factoring." });
    expect((await t.edu.submission(first.id)).status).toBe("returned");
    const sum = await t.edu.batchSummary(b.id);
    expect(sum.lms).toMatchObject({ provider: "canvas", origin: "lms" });
  });

  it("chat: grading with classes off makes a personal batch card", async () => {
    const fresh = await (async () => { const c = (await login("demo@hermes.test", "demo-password")).c; return c; })();
    const { text } = await (async () => {
      const ses = await fresh.createSession();
      const events: ChatEvent[] = [];
      await fresh.chat(ses.id, "grade these 3 worksheets", (e) => events.push(e));
      return { text: events.filter((e) => e.type === "assistant.delta").map((e) => (e as { delta: string }).delta).join("") };
    })();
    const links = findEduLinks(text);
    expect(links[0]?.kind).toBe("batch");
  });
});
