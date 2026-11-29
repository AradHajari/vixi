// Learn tab logic: capture links, review queue, quiz player, grading queue and pins, study-mode chip, graph UI, pages.
import { describe, expect, it } from "vitest";
import { newCardState, preview } from "@hermes/client/edu";
import type { AssignmentQuestion, Card, DeckDetail, QuestionGrade, QuizQuestion, RubricItem, Submission } from "@hermes/protocol";
import { captureRoute, captureTokenFrom, eduRoute, normalizeJoinCode } from "./links";
import { afterRating, clozeFaces, deckDueCount, deckItems, intervalLabels, toItems, progress, startSession, summary, type ReviewItem } from "./review";
import { canSubmit, formatClock, headline, initialResponse, move, secondsLeft, shuffledIds, toWire, toggleMulti, topicRows } from "./quiz";
import { approvalStatus, batchView, blankGrade, gradingQueue, nextToReview, pagesFor, pinsForPage, reviewedCount, scoreWith, signed, toggle, withGrade } from "./grading";
import { chatMetadata, chipState, modeLabel } from "./studyMode";
import { gestureView, sliderFraction, sliderLabel, sliderValue } from "./graphUi";
import { addShot, allSent, defaultAssignment, mimeOf, patchShot, pendingShots, removeShot, retakeShot, toggleQuestion, unassigned } from "./pages";

const TOKEN = "Qm9vay1sZXR0ZXItdG9rZW4tZm9yLXRlc3RzLTEyMzQ1Ng"; // 46 chars, base64url

describe("capture links", () => {
  it("accepts tavix.dev, staging, allowed origins, the app scheme and bare tokens", () => {
    expect(captureTokenFrom(`https://tavix.dev/c/${TOKEN}`)).toBe(TOKEN);
    expect(captureTokenFrom(`https://www-staging.vixi.example/c/${TOKEN}`)).toBe(TOKEN);
    expect(captureTokenFrom(`https://app.tavix.dev/c/${TOKEN}`)).toBe(TOKEN);
    expect(captureTokenFrom(`https://app-staging.vixi.example/c/${TOKEN}`)).toBe(TOKEN);
    expect(captureTokenFrom(`https://TAVIX.dev/c/${TOKEN}/?utm=qr#x`)).toBe(TOKEN);
    expect(captureTokenFrom(`http://10.0.2.2:8787/c/${TOKEN}`, ["http://10.0.2.2:8787"])).toBe(TOKEN);
    expect(captureTokenFrom(`hermes://learn/capture/${TOKEN}`)).toBe(TOKEN);
    expect(captureTokenFrom(`hermes:///c/${TOKEN}`)).toBe(TOKEN);
    expect(captureTokenFrom(`  ${TOKEN} `)).toBe(TOKEN);
  });
  it("rejects other sites, other paths and junk", () => {
    expect(captureTokenFrom(`https://evil.example/c/${TOKEN}`)).toBeNull();
    expect(captureTokenFrom(`http://10.0.2.2:8787/c/${TOKEN}`)).toBeNull();
    expect(captureTokenFrom(`https://tavix.dev/app/learn/${TOKEN}`)).toBeNull();
    expect(captureTokenFrom(`https://tavix.dev.evil.example/c/${TOKEN}`)).toBeNull();
    expect(captureTokenFrom("https://tavix.dev/c/bad token!")).toBeNull();
    expect(captureTokenFrom("hello")).toBeNull();
    expect(captureTokenFrom("WIFI:S:home;T:WPA;P:secret;;")).toBeNull();
  });
  it("routes", () => {
    expect(captureRoute(TOKEN)).toBe(`/learn/capture/${TOKEN}`);
    expect(eduRoute("test", "x")).toBe("/learn/quiz/x");
    expect(eduRoute("deck", "d")).toBe("/learn/review?deckId=d");
    expect(eduRoute("assignment", "a")).toBe("/learn/grade/a");
    expect(eduRoute("batch", "b")).toBe("/learn/grade/b");
    expect(eduRoute("nope", "x")).toBeNull();
    expect(normalizeJoinCode("alg3-p7kx ")).toBe("ALG3P7KX");
  });
});

const card = (id: string): Card => ({ id, deckId: "d", ord: 0, kind: "basic", front_md: id, back_md: "b", suspended: false });
describe("review session", () => {
  const now = new Date("2026-10-17T10:00:00Z");
  const items: ReviewItem[] = ["a", "b", "c", "d", "e"].map((id) => ({ card: card(id), state: newCardState(now), deckId: "d" }));
  it("interval labels match the shared FSRS preview with the card id as seed", () => {
    const l = intervalLabels(items[0]!, now);
    const p = preview(items[0]!.state, now, { seed: "a" });
    expect(l[1]).toBe(p[1].label);
    expect(l[4]).toBe(p[4].label);
    expect(l[1]).toBe("1m");
  });
  it("re-queues cards due again soon, drops the rest, and tracks progress", () => {
    let s = startSession(items);
    const soon = { state: { ...items[0]!.state, due: new Date(now.getTime() + 60_000).toISOString(), state: "learning" as const }, next: { 1: "", 2: "", 3: "", 4: "" } };
    s = afterRating(s, 1, soon, now);
    expect(s.queue.map((x) => x.card.id)).toEqual(["b", "c", "d", "a", "e"]);
    expect(progress(s)).toBe(0);
    const later = { state: { ...items[0]!.state, due: new Date(now.getTime() + 3 * 86_400_000).toISOString() }, next: { 1: "", 2: "", 3: "", 4: "" } };
    s = afterRating(s, 3, later, now);
    s = afterRating(s, 4, null, now);
    expect(s.queue.map((x) => x.card.id)).toEqual(["d", "a", "e"]);
    expect(progress(s)).toBeCloseTo(0.4);
    expect(summary(s)).toEqual({ reviewed: 3, again: 1, good: 2 });
    expect(afterRating(startSession([]), 3, null, now).queue).toEqual([]);
    expect(progress(startSession([]))).toBe(1);
  });
  it("cloze faces", () => {
    expect(clozeFaces("The {{c1::mitochondria}} makes {{c2::ATP::molecule}}.")).toEqual({ front: "The […] makes [molecule].", back: "The **mitochondria** makes **ATP**." });
  });
});

const q = (p: Partial<QuizQuestion> & Pick<QuizQuestion, "kind">): QuizQuestion => ({ id: "q1", prompt_md: "?", points: 1, ...p });
describe("quiz player", () => {
  const choices = ["a", "b", "c", "d"].map((id) => ({ id, md: id }));
  it("order questions start shuffled (deterministic, never already solved)", () => {
    const o = q({ kind: "order", choices });
    expect(shuffledIds(o)).toEqual(shuffledIds(o));
    expect(shuffledIds(o)).not.toEqual(["a", "b", "c", "d"]);
    expect([...shuffledIds(o)].sort()).toEqual(["a", "b", "c", "d"]);
    expect(initialResponse(o)).toEqual(shuffledIds(o));
    expect(initialResponse(q({ kind: "multi" }))).toEqual([]);
    expect(initialResponse(q({ kind: "mcq" }))).toBeNull();
  });
  it("knows when an answer can be checked", () => {
    expect(canSubmit(q({ kind: "mcq" }), null)).toBe(false);
    expect(canSubmit(q({ kind: "mcq" }), "a")).toBe(true);
    expect(canSubmit(q({ kind: "multi" }), [])).toBe(false);
    expect(canSubmit(q({ kind: "truefalse" }), false)).toBe(true);
    expect(canSubmit(q({ kind: "numeric" }), "abc")).toBe(false);
    expect(canSubmit(q({ kind: "numeric" }), "6")).toBe(true);
    expect(canSubmit(q({ kind: "math" }), "  ")).toBe(false);
    expect(canSubmit(q({ kind: "order", choices }), ["a", "b"])).toBe(false);
  });
  it("wire format", () => {
    expect(toWire(q({ kind: "numeric" }), " 1,200.5 ")).toBe(1200.5);
    expect(toWire(q({ kind: "numeric" }), "9.8 m/s^2")).toBe("9.8 m/s^2");
    expect(toWire(q({ kind: "fill" }), " RuBisCO ")).toBe("RuBisCO");
    expect(toggleMulti(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleMulti(["a", "b"], "a")).toEqual(["b"]);
    expect(move(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(move(["a", "b"], 0, 5)).toEqual(["a", "b"]);
  });
  it("timer and results", () => {
    expect(formatClock(299)).toBe("04:59");
    expect(formatClock(3723)).toBe("1:02:03");
    expect(formatClock(-3)).toBe("00:00");
    expect(secondsLeft("2026-10-17T10:00:00Z", 600, Date.parse("2026-10-17T10:01:00Z"))).toBe(540);
    expect(secondsLeft("2026-10-17T10:00:00Z", null, 0)).toBeNull();
    const rows = topicRows({ Pigments: { score: 1, max: 1 }, "Calvin cycle": { score: 1, max: 2 }, Rates: { score: 1.4, max: 2 } });
    expect(rows.map((r) => [r.topic, r.status])).toEqual([["Calvin cycle", "needs_work"], ["Rates", "getting_there"], ["Pigments", "mastered"]]);
    expect(headline(0.95)).toMatch(/Outstanding/);
    expect(headline(0.2)).toMatch(/start/);
  });
});

describe("grading", () => {
  const questions: AssignmentQuestion[] = [
    { id: "w1", label: "1", prompt_md: "", points: 5, region: { page: 1, box: [0.05, 0.12, 0.9, 0.24] } },
    { id: "w2", label: "2", prompt_md: "", points: 4 },
  ];
  const rubric: RubricItem[] = [
    { id: "r1", ord: 0, questionId: "w1", label: "Arithmetic error", points: -2, description: "", kind: "deduction" },
    { id: "r2", ord: 1, questionId: "w1", label: "No work shown", points: -1, description: "", kind: "deduction" },
    { id: "r3", ord: 2, questionId: "w2", label: "Set up", points: 3, description: "", kind: "credit" },
  ];
  const g = (id: string, questionId: string, status: QuestionGrade["status"], appliedItems: string[] = []): QuestionGrade =>
    ({ id, submissionId: "", questionId, score: 1, max: 5, status, appliedItems, adjustments: [], feedbackMd: "", aiConfidence: 0.8 });
  const sub = (id: string, name: string, grades: QuestionGrade[], status: Submission["status"] = "graded"): Submission =>
    ({ id, assignmentId: "a", studentId: id, studentName: name, status, source: "upload", submittedAt: null, late: false, pages: [{ blob: "k", w: 1, h: 1, questionIds: [] }], textMd: null, quizAttemptId: null, total: null, releasedAt: null, grades });
  const subs = [
    sub("s2", "Zoe", [g("z1", "w1", "ai"), g("z2", "w2", "ai")]),
    sub("s1", "Ava", [g("a1", "w1", "approved"), g("a2", "w2", "ai")]),
    sub("s3", "Max", [g("m1", "w1", "pending"), g("m2", "w2", "pending")], "submitted"),
    sub("s4", "Liam", [], "missing"),
  ];
  it("queues by question, then student; skips pending and missing", () => {
    const qu = gradingQueue(questions, subs);
    expect(qu.map((x) => x.gradeId)).toEqual(["a1", "z1", "a2", "z2"]);
    expect(nextToReview(qu)).toBe(1);
    expect(nextToReview(qu, 2)).toBe(2);
    expect(reviewedCount(qu)).toBe(1);
    expect(nextToReview(qu.map((x) => ({ ...x, status: "approved" as const })))).toBe(-1);
  });
  it("work nobody AI-graded (Free plan) is queued as blank cells that a hand grade fills in", () => {
    const free = [sub("f2", "Noah", [], "submitted"), sub("f1", "Ava", [], "submitted"), sub("f3", "Liam", [], "missing")];
    const qu = gradingQueue(questions, free);
    expect(qu.map((x) => [x.studentName, x.questionId, x.gradeId, x.status])).toEqual([
      ["Ava", "w1", "", "pending"], ["Noah", "w1", "", "pending"], ["Ava", "w2", "", "pending"], ["Noah", "w2", "", "pending"]]);
    expect(nextToReview(qu)).toBe(0);
    expect(reviewedCount(qu)).toBe(0);
    // a question with a grade keeps it; typed text counts as work too; no work and no grades is not a row
    const mixed = [sub("m1", "Mia", [g("mg", "w1", "approved")], "graded"), { ...sub("m2", "Max", [], "submitted"), pages: [], textMd: "x = 17" }, { ...sub("m3", "Ned", [], "submitted"), pages: [] }];
    expect(gradingQueue(questions, mixed).map((x) => [x.studentName, x.questionId, x.gradeId])).toEqual([["Max", "w1", ""], ["Mia", "w1", "mg"], ["Max", "w2", ""], ["Mia", "w2", ""]]);
    // blankGrade + withGrade: the first hand grade of a question is added, a later one replaces it
    const b = blankGrade(free[1]!, questions[0]!);
    expect(b).toMatchObject({ id: "", submissionId: "f1", questionId: "w1", max: 5, score: null, status: "pending", appliedItems: [] });
    const added = withGrade(undefined, { ...b, id: "n1", status: "edited", appliedItems: ["r1"], score: 3 });
    expect(added.map((x) => x.id)).toEqual(["n1"]);
    expect(withGrade(added, { ...b, id: "n1", status: "approved", score: 5 }).map((x) => [x.id, x.status, x.score])).toEqual([["n1", "approved", 5]]);
    expect(withGrade(added, { ...b, id: "n2", questionId: "w2" }).map((x) => x.id)).toEqual(["n1", "n2"]);
  });
  it("scores with the shared rule and marks edits", () => {
    expect(scoreWith(5, rubric, "w1", ["r1"], [])).toBe(3);
    expect(scoreWith(5, rubric, "w1", ["r1", "r2"], [{ points: -0.5 }])).toBe(1.5);
    expect(scoreWith(4, rubric, "w2", ["r3"], [])).toBe(3);
    expect(toggle(["r1"], "r2")).toEqual(["r1", "r2"]);
    expect(toggle(["r1", "r2"], "r1")).toEqual(["r2"]);
    expect(approvalStatus(["r1", "r2"], ["r2", "r1"])).toBe("approved");
    expect(approvalStatus(["r1"], [])).toBe("edited");
    expect(signed(-2)).toBe("−2");
    expect(signed(1)).toBe("+1");
  });
  it("pins: adjustment boxes plus applied deductions in the question region", () => {
    const grade = { ...g("x", "w1", "ai", ["r1"]), adjustments: [{ points: -0.5, reason: "Not boxed", page: 1, box: [0.1, 0.3, 0.4, 0.06] as [number, number, number, number] }] };
    const pins = pinsForPage(1, questions, [grade, g("y", "w2", "ai", ["r3"])], rubric);
    expect(pins.map((p) => [p.label, p.points, p.questionLabel])).toEqual([["Not boxed", -0.5, "1"], ["Arithmetic error", -2, "1"]]);
    expect(pins[1]!.box[0]).toBeGreaterThan(0.05);
    expect(pinsForPage(2, questions, [grade], rubric)).toEqual([]);
    expect(pagesFor({ pages: [{ blob: "", w: 1, h: 1, questionIds: ["w2"] }, { blob: "", w: 1, h: 1, questionIds: ["w1"] }] }, "w1")).toEqual([1]);
    expect(pagesFor({ pages: [{ blob: "", w: 1, h: 1, questionIds: [] }, { blob: "", w: 1, h: 1, questionIds: [] }] }, "w1")).toEqual([0, 1]);
  });

  it("personal batch card: Average, worksheets waiting, flags, still grading", () => {
    const row = (status: Submission["status"], total: number | null, flagged = false) => ({ submissionId: status + total, studentName: "A", total, max: 15, status, flagged });
    const assignment = { points: 15 } as never;
    const v = batchView({ assignment, rows: [row("graded", 11, true), row("graded", 12), row("reviewed", 13)], stats: { graded: 3, total: 3, mean: 12, median: 12 } });
    expect(v.sub).toBe("3 worksheets · Average 12/15");
    expect(v.status).toBe("2 of 3 worksheets waiting for your review · 1 to check first");
    expect(v.reviewed).toBe(1);
    expect(batchView({ assignment, rows: [row("grading", null)], stats: { graded: 0, total: 1, mean: null, median: null } })).toMatchObject({ sub: "1 worksheet", status: "Vixi is still grading…" });
    // Free plan: saved for grading by hand, no grading job, so never "still grading".
    expect(batchView({ assignment, aiGrading: false, rows: [row("submitted", null), row("submitted", null)], stats: { graded: 0, total: 2, mean: null, median: null } }).status).toBe("Ready to grade by hand in Review.");
    expect(batchView({ assignment, aiGrading: true, rows: [row("grading", null)], stats: { graded: 0, total: 1, mean: null, median: null } }).status).toBe("Vixi is still grading…");
    expect(batchView({ assignment, rows: [row("reviewed", 15)], stats: { graded: 1, total: 1, mean: 15, median: 15 } }).status).toBe("Every worksheet is reviewed.");
    expect(batchView({ assignment, rows: [], stats: { graded: 0, total: 0, mean: null, median: null } }).status).toBe("Nothing handed in yet.");
  });
});

describe("study-mode chip", () => {
  it("student choice, teacher lock, and metadata", () => {
    expect(chipState("socratic")).toEqual({ mode: "socratic", locked: false, reason: null });
    expect(chipState("cram", { tutorMode: "student_choice" }).locked).toBe(false);
    const locked = chipState("cram", { tutorMode: "socratic" }, "Mr. Ortiz");
    expect(locked).toMatchObject({ mode: "socratic", locked: true });
    expect(locked.reason).toBe("Socratic mode is set by Mr. Ortiz for this class.");
    expect(chatMetadata(chipState(null))).toBeUndefined();
    expect(chatMetadata(chipState("explain"), { setId: "s1" })).toEqual({ edu: { mode: "explain", setId: "s1" } });
    expect(chatMetadata(chipState(null), { classId: "c" })).toEqual({ edu: { classId: "c" } });
    expect(modeLabel(null)).toBe("Study mode");
    expect(modeLabel("cram")).toBe("Cram");
  });
});

describe("graph UI", () => {
  it("sliders snap to their step and clamp", () => {
    expect(sliderValue(0.5, -3, 3, 0.1)).toBe(0);
    expect(sliderValue(0.61, -3, 3, 0.1)).toBe(0.7);
    expect(sliderValue(2, 0.1, 4, 0.1)).toBe(4);
    expect(sliderValue(-1, 0.1, 4)).toBe(0.1);
    expect(sliderFraction(2, -3, 3)).toBeCloseTo(5 / 6);
    expect(sliderLabel(-1.2, 0.1)).toBe("−1.2");
    expect(sliderLabel(2, 1)).toBe("2");
  });
  it("gesture view: pan follows the finger, pinch keeps the focal point", () => {
    const v = { x: [-10, 10] as [number, number], y: [-5, 5] as [number, number] };
    const moved = gestureView(v, 200, 100, { dx: 20, dy: 0, scale: 1, fx: 0, fy: 0 });
    expect(moved.x[0]).toBeCloseTo(-12);
    const zoomed = gestureView(v, 200, 100, { dx: 0, dy: 0, scale: 2, fx: 100, fy: 50 });
    expect(zoomed.x).toEqual([-5, 5]);
    expect(zoomed.y[0]).toBeCloseTo(-2.5);
  });
});

describe("capture pages", () => {
  it("add, retake in place, remove, statuses", () => {
    let l = addShot([], { uri: "file:///a.jpg", w: 10, h: 20 });
    l = addShot(l, { uri: "file:///b.png", w: 10, h: 20 });
    expect(addShot(l, { uri: "x", w: 1, h: 1 }, 2)).toHaveLength(2);
    l = patchShot(l, l[0]!.key, { status: "sent", itemId: "i1" });
    const r = retakeShot(l, l[0]!.key, { uri: "file:///c.jpg", w: 1, h: 1 });
    expect(r.replaced?.itemId).toBe("i1");
    expect(r.list.map((x) => x.uri)).toEqual(["file:///c.jpg", "file:///b.png"]);
    expect(pendingShots(r.list)).toHaveLength(2);
    expect(allSent(r.list)).toBe(false);
    expect(allSent(r.list.map((x) => ({ ...x, status: "sent" as const })))).toBe(true);
    expect(removeShot(r.list, r.list[1]!.key)).toHaveLength(1);
    expect(mimeOf("file:///x/IMG_1.PNG")).toBe("image/png");
    expect(mimeOf("content://media/1")).toBe("image/jpeg");
  });
  it("page → question assignment", () => {
    expect(defaultAssignment(1, ["w1", "w2", "w3"])).toEqual([["w1", "w2", "w3"]]);
    expect(defaultAssignment(2, ["w1", "w2", "w3"])).toEqual([["w1", "w2"], ["w3"]]);
    expect(defaultAssignment(3, ["w1"])).toEqual([["w1"], [], []]);
    const a = toggleQuestion([["w1"], []], 1, "w2");
    expect(a).toEqual([["w1"], ["w2"]]);
    expect(unassigned(a, ["w1", "w2", "w3"])).toEqual(["w3"]);
    expect(toggleQuestion(a, 0, "w1")).toEqual([[], ["w2"]]);
  });
});

describe("cards without a state (BUG-DEV-26 / 27)", () => {
  const T = new Date("2026-10-29T12:00:00Z");
  const card = (id: string): Card => ({ id, deck_id: "d1", ord: 0, front_md: "q", back_md: "a", suspended: false } as unknown as Card);
  it("toItems turns a null state into a new card and the labels do not throw", () => {
    const [it0] = toItems([{ card: card("c1"), state: null, deckId: "d1" }], T);
    expect(it0!.state.state).toBe("new");
    expect(intervalLabels(it0!, T)[1]).toBe("1m");
  });
  it("afterRating(Again) requeues such an item", () => {
    const items = toItems([{ card: card("c1"), state: null, deckId: "d1" }], T);
    const result = { state: preview(items[0]!.state, T)[1].state, next: { 1: "", 2: "", 3: "", 4: "" } };
    const s = afterRating(startSession(items), 1, result, T);
    expect(s.queue).toHaveLength(1);
    expect(s.done).toHaveLength(1);
  });
  it("deckItems and deckDueCount work when the deck has no states", () => {
    const deck = { id: "d1", cards: [card("a"), { ...card("b"), suspended: true }, card("c")], states: undefined } as unknown as DeckDetail;
    expect(deckItems(deck, T).map((x) => x.card.id)).toEqual(["a", "c"]);
    expect(deckItems(deck, T)[0]!.state.state).toBe("new");
    expect(deckDueCount(deck, T)).toBe(2);
    expect(deckDueCount({ ...deck, states: {} }, T)).toBe(2);
  });
});
