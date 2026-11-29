import type { QuizQuestion } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { checkAnswer, expectedText, mathEquivalent, mathListEquivalent, normalizeText, parseNumber, sameText, summarizeAttempt } from "./check.ts";

const q = (x: Partial<QuizQuestion> & Pick<QuizQuestion, "kind">): QuizQuestion => ({ id: "q1", prompt_md: "?", points: 1, ...x });
const choices = [{ id: "a", md: "Chlorophyll" }, { id: "b", md: "Glucose" }, { id: "c", md: "Oxygen" }, { id: "d", md: "Water" }];

describe("normalizeText / sameText / parseNumber", () => {
  it("normalizes case, spaces, punctuation and quotes", () => {
    expect(normalizeText("  The   Calvin-Cycle! ")).toBe("the calvin cycle");
    expect(normalizeText("“Mitochondria.”")).toBe("mitochondria");
    expect(normalizeText("-3.5 apples, -2")).toBe("-3.5 apples -2");
    expect(normalizeText("1/2")).toBe("1/2");
  });
  it("compares text and numbers", () => {
    expect(sameText("0.5", "1/2")).toBe(true);
    expect(sameText(".50", "1/2")).toBe(true);
    expect(sameText("Mitochondria.", "mitochondria")).toBe(true);
    expect(sameText("", "")).toBe(false);
    expect(sameText("2 m", "2")).toBe(false);
    expect(sameText("cat", "dog")).toBe(false);
  });
  it.each([
    ["1,234.5", 1234.5, ""], ["1,234,567", 1234567, ""], ["3,5", 3.5, ""], ["-2.5e-3", -0.0025, ""], ["1.2 × 10^3", 1200, ""],
    ["1.2x10^-3", 0.0012, ""], ["6.02*10^(23)", 6.02e23, ""], ["1/2", 0.5, ""], ["50 %", 50, "%"], ["9.8 m/s^2", 9.8, "m/s^2"], ["−4", -4, ""],
    [".5", 0.5, ""], ["sqrt(2)", Math.SQRT2, ""], ["pi/2", Math.PI / 2, ""], ["2pi", 2 * Math.PI, ""], ["\\frac{1}{2}", 0.5, ""], ["+7", 7, ""],
  ] as [string, number, string][])("%s", (s, value, unit) => {
    const r = parseNumber(s)!;
    expect(r.value).toBeCloseTo(value, 9);
    expect(r.unit).toBe(unit);
  });
  it("returns null when there is no number", () => {
    for (const s of ["", "  ", "abc", "x + 1", "1/0", "(", "sqrt(-1)"]) expect(parseNumber(s)).toBeNull();
  });
});

describe("mathEquivalent", () => {
  it.each([
    ["2x+1", "1+2x"], ["(x+1)^2", "x^2+2x+1"], ["\\frac{1}{2}x^2", "x^2/2"], ["y=2x+1", "2x+1"], ["2x+1", "y = 2x + 1"], ["2y=4x+2", "y=2x+1"],
    ["x=3", "3"], ["sin(2x)", "2sin(x)cos(x)"], ["1/x", "x^-1"], ["\\sqrt{x}", "x^(1/2)"], ["ln(x) + ln(y)", "ln(xy)"], ["e^(2t)", "(e^t)^2"],
    ["x^2 - y^2 = 0", "(x-y)(x+y) = 0"], ["0", "x - x"], ["x = 0", "2x = 0"], ["pi", "3.14159265358979"],
  ])("%s ≡ %s", (a, b) => {
    expect(mathEquivalent(a, b)).toEqual({ equivalent: true });
  });
  it.each([
    ["2^x", "x^2"], ["sqrt(x^2)", "x"], ["x+1", "x+2"], ["y = 2x", "2x + 1"], ["x = 1", "x"], ["x^2 = 1", "x = 1"], ["x", "x = 0"],
    ["x - 1 = 0", "x + 1 = 0"], ["sqrt(x)", "x"], ["1", "sqrt(-1)"], ["x = 2", "x + 0 = 3"],
  ])("%s ≢ %s", (a, b) => {
    expect(mathEquivalent(a, b).equivalent).toBe(false);
  });
  it("reports unreadable answers and keys", () => {
    expect(mathEquivalent("x+", "x").error).toMatch(/^The answer key is not a valid expression/);
    expect(mathEquivalent("x", "x+").error).toMatch(/^Couldn't read your answer: Expression ends too early/);
    expect(mathEquivalent("x", "a = b = c").error).toMatch(/Too many "=" signs/);
    expect(mathEquivalent("x = 1", " = 2").error).toMatch(/Missing left side/);
    expect(mathEquivalent("x = 1", "x = ").error).toMatch(/Missing right side/);
  });
  it("says when no point is defined for both", () => {
    expect(mathEquivalent("sqrt(-1 - x^2)", "sqrt(-2 - x^2)")).toEqual({ equivalent: false, error: "Couldn't find points where both expressions are defined." });
  });
  it("respects tolerance and point count options", () => {
    expect(mathEquivalent("x", "1.001x", { tolerance: 0.01 }).equivalent).toBe(true);
    expect(mathEquivalent("x", "1.001x").equivalent).toBe(false);
    expect(mathEquivalent("x", "x", { points: 3, seed: 7 }).equivalent).toBe(true);
  });
  it("compares lists as multisets", () => {
    expect(mathListEquivalent("2, -2", "-2,2").equivalent).toBe(true);
    expect(mathListEquivalent("x=2 or x=-2", "x = -2; x = 2").equivalent).toBe(true);
    expect(mathListEquivalent("f(1, 2), 3", "3, f(1, 2)").equivalent).toBe(false); // "f(1, 2)" is not an expression
    expect(mathListEquivalent("2, -2", "2").equivalent).toBe(false);
    expect(mathListEquivalent("2, -2", "2, 2").equivalent).toBe(false);
    expect(mathListEquivalent("(1,2), [3]", "[3], (1,2)").equivalent).toBe(false);
    expect(mathListEquivalent("x", "x").equivalent).toBe(true);
  });
});

describe("checkAnswer", () => {
  it("mcq by id, id case, or choice text", () => {
    const m = q({ kind: "mcq", choices, answer: "a", explanation_md: "Chlorophyll absorbs light.", points: 2 });
    expect(checkAnswer(m, "a")).toEqual({ correct: true, score: 2, max: 2, explanation_md: "Chlorophyll absorbs light.", expected: "Chlorophyll" });
    expect(checkAnswer(m, "A").correct).toBe(true);
    expect(checkAnswer(m, "chlorophyll").correct).toBe(true);
    expect(checkAnswer(m, ["a"]).correct).toBe(true);
    expect(checkAnswer(m, []).correct).toBe(false);
    expect(checkAnswer(m, "b")).toMatchObject({ correct: false, score: 0 });
    expect(checkAnswer(q({ kind: "mcq", answer: "x" }), "x").correct).toBe(true); // no choices listed
  });
  it("multi with partial credit", () => {
    const m = q({ kind: "multi", choices, answer: ["a", "c"], points: 4 });
    expect(checkAnswer(m, ["c", "a"])).toMatchObject({ correct: true, score: 4 });
    expect(checkAnswer(m, "a, c").correct).toBe(true);
    expect(checkAnswer(m, ["a"])).toMatchObject({ correct: false, score: 2, feedback_md: "You missed at least one correct choice." });
    expect(checkAnswer(m, ["a", "b"])).toMatchObject({ correct: false, score: 0, feedback_md: "Some of your choices are not correct." });
    expect(checkAnswer(m, ["b", "d"]).score).toBe(0);
    expect(checkAnswer(q({ kind: "multi", answer: [] }), ["a"]).score).toBe(0);
    expect(checkAnswer(q({ kind: "multi" }), []).correct).toBe(true);
    expect(expectedText(m)).toBe("Chlorophyll, Oxygen");
  });
  it("truefalse with many spellings", () => {
    const t = q({ kind: "truefalse", answer: true });
    for (const r of [true, "true", "T", "yes", "1", "vrai"]) expect(checkAnswer(t, r as never).correct).toBe(true);
    for (const r of [false, "false", "no", "0", "Falsch"]) expect(checkAnswer(t, r as never).correct).toBe(false);
    expect(checkAnswer(t, "maybe")).toMatchObject({ correct: false, feedback_md: "Answer True or False." });
    expect(checkAnswer(q({ kind: "truefalse", answer: "false" }), [false] as never).correct).toBe(true);
    expect(expectedText(t)).toBe("True");
    expect(expectedText(q({ kind: "truefalse", answer: false }))).toBe("False");
  });
  it("fill: case, spaces, punctuation, accept[] and numbers", () => {
    const f = q({ kind: "fill", answer: "Calvin cycle", accept: ["light-independent reactions", "dark reactions"] });
    expect(checkAnswer(f, "  calvin   CYCLE. ").correct).toBe(true);
    expect(checkAnswer(f, "Light independent reactions").correct).toBe(true);
    expect(checkAnswer(f, ["dark", "reactions"]).correct).toBe(true);
    expect(checkAnswer(f, "Krebs cycle").correct).toBe(false);
    expect(checkAnswer(q({ kind: "fill", answer: "0.5" }), "1/2").correct).toBe(true);
    expect(checkAnswer(q({ kind: "fill" }), "").correct).toBe(false);
  });
  it("fill with several blanks gives partial credit", () => {
    const f = q({ kind: "fill", answer: ["carbon dioxide", "water"], points: 2 });
    expect(checkAnswer(f, ["Carbon dioxide", "water"])).toMatchObject({ correct: true, score: 2 });
    expect(checkAnswer(f, "carbon dioxide; sugar")).toMatchObject({ correct: false, score: 1 });
    expect(checkAnswer(f, ["water"]).score).toBe(0);
    expect(expectedText(f)).toBe("carbon dioxide, water");
  });
  it("numeric: tolerance, units, scientific notation, commas", () => {
    const n = q({ kind: "numeric", answer: 9.8, unit: "m/s^2", tolerance: 0.05 });
    expect(checkAnswer(n, "9.81 m/s^2").correct).toBe(true);
    expect(checkAnswer(n, "9.81 m/s²").correct).toBe(true);
    expect(checkAnswer(n, 9.79).correct).toBe(true);
    expect(checkAnswer(n, "9.9")).toMatchObject({ correct: false });
    expect(checkAnswer(n, "9.8 km/h")).toMatchObject({ correct: false, feedback_md: "Check your units: the answer is in m/s^2." });
    expect(checkAnswer(n, "nine")).toMatchObject({ correct: false, feedback_md: "Enter a number, like 3.5, 1/2 or 2.1e-3." });
    expect(expectedText(n)).toBe("9.8 m/s^2");
    const big = q({ kind: "numeric", answer: "6.02e23" });
    expect(checkAnswer(big, "6.02 × 10^23").correct).toBe(true);
    expect(checkAnswer(big, "602,000,000,000,000,000,000,000").correct).toBe(true);
    expect(checkAnswer(q({ kind: "numeric", answer: 1234 }), "1,234").correct).toBe(true);
    expect(checkAnswer(q({ kind: "numeric", answer: 0.1 }), "0.1000000000001").correct).toBe(true);
    expect(checkAnswer(q({ kind: "numeric", answer: 5 }), "5 kg")).toMatchObject({ correct: false, feedback_md: "This answer doesn't take a unit." });
    expect(checkAnswer(q({ kind: "numeric", answer: 50 }), "50%").correct).toBe(true);
    expect(checkAnswer(q({ kind: "numeric", answer: "abc" }), "1")).toMatchObject({ correct: false, feedback_md: "This question has no numeric answer key." });
    expect(checkAnswer(q({ kind: "numeric" }), "1").correct).toBe(false);
    expect(expectedText(q({ kind: "numeric", answer: 3 }))).toBe("3");
  });
  it("math: equivalent expressions, LaTeX input, lists, accept[]", () => {
    const m = q({ kind: "math", answer: "\\frac{d}{dx}", accept: [] });
    expect(checkAnswer(m, "x").correct).toBe(false);
    const d = q({ kind: "math", answer: "3x^2 + 2x", points: 2 });
    expect(checkAnswer(d, "x(3x+2)")).toMatchObject({ correct: true, score: 2 });
    expect(checkAnswer(d, "6x")).toMatchObject({ correct: false, score: 0 });
    expect(checkAnswer(d, "3x^{2}+2x").correct).toBe(true);
    expect(checkAnswer(d, "")).toMatchObject({ correct: false, feedback_md: "Enter an answer." });
    expect(checkAnswer(d, "3x^2 +")).toMatchObject({ correct: false, feedback_md: expect.stringMatching(/^Couldn't read your answer/) });
    expect(checkAnswer(q({ kind: "math", answer: ["2", "-2"] }), ["-2", "2"]).correct).toBe(true);
    expect(checkAnswer(q({ kind: "math", answer: "x = 2 or x = -2" }), "x=-2, x=2").correct).toBe(true);
    expect(checkAnswer(q({ kind: "math", answer: "2x", accept: ["x+x+0"] }), "x+x").correct).toBe(true);
    expect(checkAnswer(q({ kind: "math" }), "1").correct).toBe(false);
  });
  it("order with partial credit", () => {
    const o = q({ kind: "order", choices, answer: ["a", "b", "c", "d"], points: 4 });
    expect(checkAnswer(o, ["a", "b", "c", "d"])).toMatchObject({ correct: true, score: 4 });
    expect(checkAnswer(o, ["Chlorophyll", "Glucose", "Water", "Oxygen"])).toMatchObject({ correct: false, score: 2, feedback_md: "2 of 4 in the right place." });
    expect(checkAnswer(o, ["a", "b", "c"]).correct).toBe(false);
    expect(checkAnswer(q({ kind: "order" }), []).correct).toBe(true);
    expect(checkAnswer(q({ kind: "order", answer: [] }), ["a"]).correct).toBe(false);
    expect(expectedText(o)).toBe("Chlorophyll → Glucose → Oxygen → Water");
  });
  it("short answers need the judge unless they match the key", () => {
    const s = q({ kind: "short", answer: "Light energy becomes chemical energy", expected_md: "Light → chemical energy", accept: ["it stores light as chemical energy"] });
    expect(checkAnswer(s, "light energy becomes chemical energy.")).toMatchObject({ correct: true, score: 1 });
    expect(checkAnswer(s, "It stores light as chemical energy")).toMatchObject({ correct: true });
    expect(checkAnswer(s, "Plants eat sunlight")).toMatchObject({ correct: false, score: 0, needsJudge: true });
    expect(checkAnswer(s, ["plants", "grow"]).needsJudge).toBe(true);
    const noKey = q({ kind: "short", expected_md: "Any reasonable answer" });
    expect(checkAnswer(noKey, "x")).toMatchObject({ needsJudge: true, expected: "Any reasonable answer" });
    expect(expectedText(q({ kind: "short" }))).toBeUndefined();
  });
  it("uses 1 point when points is missing", () => {
    expect(checkAnswer({ id: "x", kind: "fill", prompt_md: "", answer: "a" } as QuizQuestion, "a").max).toBe(1);
  });
});

describe("summarizeAttempt", () => {
  it("totals by topic and lists missed questions", () => {
    const qs: QuizQuestion[] = [
      q({ id: "1", kind: "mcq", topic: "Light reactions", points: 2 }), q({ id: "2", kind: "fill", topic: "Light reactions" }),
      q({ id: "3", kind: "numeric", topic: "Calvin cycle" }), q({ id: "4", kind: "math" }), { id: "5", kind: "fill", prompt_md: "" } as QuizQuestion,
    ];
    const s = summarizeAttempt(qs, [
      { questionId: "1", correct: true, score: 2 }, { questionId: "2", correct: false, score: 0 },
      { questionId: "3", correct: false, score: 0.33333 }, { questionId: "3", correct: true, score: 1 },
    ]);
    expect(s).toEqual({
      score: 3, max: 6, missed: ["2", "4", "5"],
      byTopic: { "Light reactions": { score: 2, max: 3 }, "Calvin cycle": { score: 1, max: 1 }, General: { score: 0, max: 2 } },
    });
  });
});
