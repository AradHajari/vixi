import { describe, expect, it } from "vitest";
import type { QuestionGrade, RubricItem, Submission } from "@hermes/protocol";
import { assign, available, dropRow, initRows, summary, toDraft } from "./bulk-match";
import { blankGrade, cellTone, fmtPoints, fmtScore, gradable, keyAction, nextToReview, questionProgress, releasable, rescoreSubmissions, scoreFor, toggleItem, withAdjustments, withGrade } from "@vixi/ui/components/learn/teach/grading-model";
import { mathToText, parseBlocks, parseInline, parseMath, plainText } from "@vixi/ui/components/learn/teach/rich-text-parse";

const item = (id: string, questionId: string, points: number, kind: RubricItem["kind"]): RubricItem => ({ id, questionId, points, kind, label: id, description: "", ord: 0 });
const rubric = [item("d1", "q1", -2, "deduction"), item("d2", "q1", -1, "deduction"), item("c1", "q2", 3, "credit"), item("c2", "q2", 2, "credit")];
const grade = (questionId: string, max: number, appliedItems: string[], extra: Partial<QuestionGrade> = {}): QuestionGrade => ({
  id: `g-${questionId}`, submissionId: "s", questionId, max, appliedItems, adjustments: [], status: "ai", score: null, feedbackMd: "", aiConfidence: 0.9, ...extra,
});

describe("score math (questionScore, contract §1.2)", () => {
  it("deduction rubrics start at max, credit rubrics at 0, clamped to [0, max]", () => {
    expect(scoreFor(grade("q1", 5, []), rubric)).toBe(5);
    expect(scoreFor(grade("q1", 5, ["d1"]), rubric)).toBe(3);
    expect(scoreFor(grade("q1", 5, ["d1", "d2"]), rubric)).toBe(2);
    expect(scoreFor(grade("q1", 2, ["d1", "d2"]), rubric)).toBe(0);
    expect(scoreFor(grade("q2", 6, ["c1"]), rubric)).toBe(3);
    expect(scoreFor(grade("q2", 4, ["c1", "c2"]), rubric)).toBe(4);
    expect(scoreFor(grade("q2", 6, ["c1"], { adjustments: [{ points: -0.5, reason: "units" }] }), rubric)).toBe(2.5);
  });

  it("ignores items of other questions", () => {
    expect(scoreFor(grade("q1", 5, ["c1"]), rubric)).toBe(5);
  });

  it("toggling an item re-scores, marks edited and drops its pin", () => {
    const g = grade("q1", 5, ["d1"], { anchors: [{ itemId: "d1", page: 1, box: [0.1, 0.2, 0.3, 0.05] }] });
    const off = toggleItem(g, "d1", rubric);
    expect(off).toMatchObject({ appliedItems: [], score: 5, status: "edited", anchors: [] });
    const on = toggleItem(off, "d2", rubric);
    expect(on).toMatchObject({ appliedItems: ["d2"], score: 4 });
    expect(withAdjustments(on, [{ points: 1, reason: "nice" }], rubric).score).toBe(5);
  });

  it("rubric edits re-score every graded cell and count the ones using the item", () => {
    const sub = (id: string, grades: QuestionGrade[]): Submission => ({ id, assignmentId: "a", studentId: id, studentName: id, status: "graded", source: "upload", submittedAt: null, late: false, pages: [], textMd: null, quizAttemptId: null, total: null, releasedAt: null, grades });
    const subs = [sub("s1", [grade("q1", 5, ["d1"]), grade("q2", 6, ["c1"])]), sub("s2", [grade("q1", 5, []), grade("q2", 6, [], { status: "pending" })])];
    const edited = rubric.map((r) => (r.id === "d1" ? { ...r, points: -3 } : r));
    const { subs: out, affected } = rescoreSubmissions(subs, edited, "d1");
    expect(affected).toBe(1);
    expect(out[0]!.grades!.map((g) => g.score)).toEqual([2, 3]);
    expect(out[0]!.total).toBe(5);
    expect(out[1]!.grades![1]!.score).toBeNull();
    expect(out[1]!.total).toBeNull();
  });
});

describe("keyboard reducer", () => {
  const ctx = { itemIds: ["a", "b", "c"], index: 1, count: 3 };
  it("maps keys to actions", () => {
    expect(keyAction({ key: "1" }, ctx)).toEqual({ t: "toggle", itemId: "a" });
    expect(keyAction({ key: "3" }, ctx)).toEqual({ t: "toggle", itemId: "c" });
    expect(keyAction({ key: "4" }, ctx)).toBeNull();
    expect(keyAction({ key: "A" }, ctx)).toEqual({ t: "approve" });
    expect(keyAction({ key: "j" }, ctx)).toEqual({ t: "move", to: 2 });
    expect(keyAction({ key: "k" }, ctx)).toEqual({ t: "move", to: 0 });
    expect(keyAction({ key: "r" }, ctx)).toEqual({ t: "regrade" });
    expect(keyAction({ key: "]" }, ctx)).toEqual({ t: "question", delta: 1 });
    expect(keyAction({ key: "?" }, ctx)).toEqual({ t: "help" });
  });
  it("stops at the ends and ignores typing and shortcuts", () => {
    expect(keyAction({ key: "j" }, { ...ctx, index: 2 })).toBeNull();
    expect(keyAction({ key: "k" }, { ...ctx, index: 0 })).toBeNull();
    expect(keyAction({ key: "a", inField: true }, ctx)).toBeNull();
    expect(keyAction({ key: "1", metaKey: true }, ctx)).toBeNull();
    expect(keyAction({ key: "x" }, ctx)).toBeNull();
  });
});

describe("grid helpers", () => {
  const sub = (id: string, status: Submission["status"], grades: QuestionGrade[]): Submission => ({ id, assignmentId: "a", studentId: id, studentName: id, status, source: "upload", submittedAt: null, late: false, pages: [], textMd: null, quizAttemptId: null, total: null, releasedAt: null, grades });
  const subs = [
    sub("s1", "graded", [grade("q1", 5, [], { status: "ai", score: 5 })]),
    sub("s2", "reviewed", [grade("q1", 5, ["d1"], { status: "approved", score: 3 })]),
    sub("s3", "submitted", [grade("q1", 5, [], { status: "pending" })]),
    sub("s4", "missing", []),
  ];
  it("progress per question", () => {
    expect(questionProgress(subs, [{ id: "q1" }])).toEqual([{ questionId: "q1", total: 3, pending: 1, ai: 1, reviewed: 1, mean: 4 }]);
  });
  // Free plan (recheck 2026-11-02, rc-platform UX-EDU-6): work with no AI pass has no grades; the teacher grades it by hand.
  it("work with no grades yet is gradable by hand; each question starts as a blank grade", () => {
    const page = { blob: "b", w: 10, h: 10, questionIds: [] };
    const ungraded = { ...sub("u1", "submitted", []), pages: [page] };
    const typed = { ...sub("u2", "submitted", []), textMd: "x = 17" };
    const nothing = sub("u3", "submitted", []);
    expect(gradable([ungraded, typed, nothing, ...subs]).map((s) => s.id)).toEqual(["u1", "u2", "s1", "s2", "s3"]);
    expect(questionProgress([ungraded, typed], [{ id: "q1" }])).toEqual([{ questionId: "q1", total: 2, pending: 0, ai: 0, reviewed: 0, mean: null }]);
    const b = blankGrade(ungraded, { id: "q1", points: 4 });
    expect(b).toMatchObject({ id: "", submissionId: "u1", questionId: "q1", score: null, max: 4, status: "pending", appliedItems: [] });
    // The first edit's grade replaces the blank one: one grade per question.
    const made = { ...b, id: "g9", status: "edited" as const, score: 3 };
    expect(withGrade(undefined, made)).toEqual([made]);
    expect(withGrade([b], made)).toEqual([made]);
    expect(withGrade([made], { ...made, score: 4 }).map((g) => g.score)).toEqual([4]);
    expect(withGrade([made], { ...made, questionId: "q2", id: "g10" }).map((g) => g.questionId)).toEqual(["q1", "q2"]);
    // The next student still to grade includes one with no grade at all.
    expect(nextToReview([ungraded, subs[1]!], "q1", 1)).toBe(0);
    expect(nextToReview([subs[1]!], "q1", 0)).toBe(-1);
  });
  it("next student to review wraps around", () => {
    expect(nextToReview(subs.slice(0, 3), "q1", 0)).toBe(2);
    expect(nextToReview(subs.slice(0, 3), "q1", 2)).toBe(0);
    expect(nextToReview(subs.slice(1, 2), "q1", 0)).toBe(-1);
  });
  it("release selection", () => {
    expect(releasable(subs, null).map((s) => s.id)).toEqual(["s2"]);
    expect(releasable(subs, new Set(["s1", "s3"])).map((s) => s.id)).toEqual(["s1"]);
  });
  it("tones and formatting", () => {
    expect([cellTone(undefined), cellTone({ status: "pending" }), cellTone({ status: "ai" }), cellTone({ status: "edited" })]).toEqual(["empty", "pending", "ai", "reviewed"]);
    expect([fmtScore(null), fmtScore(4), fmtScore(2.5), fmtScore(1.25)]).toEqual(["–", "4", "2.5", "1.25"]);
    expect([fmtPoints(-2), fmtPoints(3), fmtPoints(0)]).toEqual(["−2", "+3", "0"]);
  });
});

describe("bulk match table", () => {
  const page = (blob: string) => ({ blob, w: 10, h: 10, questionIds: [] });
  const draft = [
    { studentId: "u1", studentName: "Liam Chen", pages: [page("b1")], confidence: 0.99 },
    { studentId: null, studentName: "scan-2.png", pages: [page("b2")], confidence: 0 },
    { studentId: null, studentName: "scan-3.png", pages: [page("b3"), page("b4")], confidence: 0 },
  ];
  const roster = [{ userId: "u1", name: "Liam Chen" }, { userId: "u2", name: "Sofia Garcia" }, { userId: "u3", name: "Ava Johnson" }];

  it("starts from the server proposal", () => {
    const rows = initRows(draft);
    expect(rows.map((r) => [r.studentId, r.auto])).toEqual([["u1", true], [null, false], [null, false]]);
    expect(summary(rows)).toMatchObject({ total: 3, matched: 1, unmatched: 2, ready: true });
  });

  it("assigning a student moves them off any other row; dropdowns hide students used elsewhere", () => {
    let rows = initRows(draft);
    rows = assign(rows, rows[1]!.key, "u2");
    expect(available(rows, roster, rows[2]!.key).map((m) => m.userId)).toEqual(["u3"]);
    expect(available(rows, roster, rows[1]!.key).map((m) => m.userId)).toEqual(["u2", "u3"]);
    rows = assign(rows, rows[2]!.key, "u1");
    expect(rows.map((r) => r.studentId)).toEqual([null, "u2", "u1"]);
    expect(summary(rows)).toMatchObject({ matched: 2, unmatched: 1, duplicates: [] });
  });

  it("confirmed draft uses roster names for matched rows and keeps names for unmatched ones", () => {
    let rows = assign(initRows(draft), "1:b2", "u3");
    rows = dropRow(rows, "2:b3");
    expect(toDraft(rows, roster).map((d) => [d.studentId, d.studentName, d.pages.length])).toEqual([["u1", "Liam Chen", 1], ["u3", "Ava Johnson", 1]]);
    expect(toDraft(initRows(draft), roster)[1]).toMatchObject({ studentId: null, studentName: "scan-2.png" });
  });

  it("flags double matches", () => {
    const rows = initRows([draft[0]!, { ...draft[1]!, studentId: "u1" }]);
    expect(summary(rows)).toMatchObject({ duplicates: ["u1"], ready: false });
  });
});

describe("rich text", () => {
  it("parses the LaTeX subset", () => {
    expect(mathToText(parseMath("3x + 5 = 20"))).toBe("3x + 5 = 20");
    expect(mathToText(parseMath("\\frac{d}{dx} x^3"))).toBe("(d)/(dx) x^3");
    expect(mathToText(parseMath("x^{2} - 1 \\le \\sqrt{y}"))).toBe("x^2 − 1 ≤ √(y)");
    expect(mathToText(parseMath("6CO_2 \\xrightarrow{light} C_6"))).toBe("6CO_2 → C_6");
    expect(mathToText(parseMath("\\text{slope} \\cdot \\unknown"))).toBe("slope · unknown");
    expect(parseMath("x^2")).toEqual([{ k: "t", v: "x" }, { k: "sup", c: [{ k: "t", v: "2" }] }]);
  });
  it("parses inline markdown, math and escaped dollars", () => {
    expect(parseInline("Solve $3x = 15$ **now**")).toEqual([
      { k: "text", v: "Solve " }, { k: "math", c: [{ k: "t", v: "3x = 15" }], display: false }, { k: "text", v: " " }, { k: "bold", c: [{ k: "text", v: "now" }] },
    ]);
    expect(plainText("costs \\$15 plus \\$0.10")).toBe("costs $15 plus $0.10");
    expect(plainText("an unclosed $ sign")).toBe("an unclosed $ sign");
  });
  it("splits blocks", () => {
    expect(parseBlocks("Intro\n\n- one\n- two\n\n$$x^2$$").map((b) => b.k)).toEqual(["p", "ul", "math"]);
  });
});
