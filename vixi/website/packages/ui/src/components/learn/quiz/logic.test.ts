import { describe, expect, it } from "vitest";
import type { QuizQuestion } from "@hermes/protocol";
import { choiceStates, correctChoiceIds, initialResponse, isAnswered, seededShuffle, tfValue, topicRows, verdict } from "./logic";

const mcq: QuizQuestion = { id: "q1", kind: "mcq", prompt_md: "?", points: 1, choices: [{ id: "a", md: "Chlorophyll a" }, { id: "b", md: "Carotene" }, { id: "c", md: "Xanthophyll" }], answer: "a" };
const stripped: QuizQuestion = { ...mcq, answer: undefined };
const multi: QuizQuestion = { id: "q2", kind: "multi", prompt_md: "?", points: 2, choices: [{ id: "a", md: "ATP" }, { id: "b", md: "NADPH" }, { id: "c", md: "Glucose" }] };
const order: QuizQuestion = { id: "q7", kind: "order", prompt_md: "?", points: 2, choices: [{ id: "a", md: "1" }, { id: "b", md: "2" }, { id: "c", md: "3" }, { id: "d", md: "4" }] };

describe("quiz logic", () => {
  it("shuffles deterministically and never starts an order question solved", () => {
    expect(seededShuffle([1, 2, 3, 4, 5], "s")).toEqual(seededShuffle([1, 2, 3, 4, 5], "s"));
    expect([...seededShuffle([1, 2, 3, 4, 5], "s")].sort()).toEqual([1, 2, 3, 4, 5]);
    const r = initialResponse(order) as string[];
    expect([...r].sort()).toEqual(["a", "b", "c", "d"]);
    expect(r).not.toEqual(["a", "b", "c", "d"]);
    expect(initialResponse(mcq)).toBeUndefined();
  });
  it("knows when a response can be checked", () => {
    expect(isAnswered(mcq, undefined)).toBe(false);
    expect(isAnswered(mcq, "a")).toBe(true);
    expect(isAnswered({ ...mcq, kind: "fill" }, "  ")).toBe(false);
    expect(isAnswered({ ...mcq, kind: "truefalse" }, false)).toBe(true);
    expect(isAnswered(multi, [])).toBe(false);
    expect(isAnswered(multi, ["a"])).toBe(true);
    expect(tfValue("true")).toBe(true);
    expect(tfValue(false)).toBe(false);
    expect(tfValue("x")).toBeNull();
  });
  it("finds the correct choices from the key or the server's expected text", () => {
    expect(correctChoiceIds(mcq)).toEqual(["a"]);
    expect(correctChoiceIds(stripped, { expected: "Chlorophyll a" })).toEqual(["a"]);
    expect(correctChoiceIds(multi, { expected: "ATP, NADPH" })).toEqual(["a", "b"]);
    expect(correctChoiceIds(order, { expected: "2 → 1 → 3 → 4" })).toEqual(["b", "a", "c", "d"]);
    expect(correctChoiceIds(stripped, null)).toEqual([]);
  });
  it("colours choices: picked right, picked wrong, missed right answer", () => {
    expect(choiceStates(mcq, "b")).toEqual({ a: "idle", b: "selected", c: "idle" });
    expect(choiceStates(stripped, "b", { correct: false, expected: "Chlorophyll a" })).toEqual({ a: "missed", b: "wrong", c: "idle" });
    expect(choiceStates(stripped, "a", { correct: true, expected: "Chlorophyll a" })).toEqual({ a: "correct", b: "idle", c: "idle" });
    expect(choiceStates(multi, ["a", "c"], { correct: false, expected: "ATP, NADPH" })).toEqual({ a: "correct", b: "missed", c: "wrong" });
  });
  it("sorts topics worst first with a status", () => {
    const rows = topicRows({ Pigments: { score: 1, max: 1 }, Rates: { score: 0, max: 2 }, Calvin: { score: 1.4, max: 2 } });
    expect(rows.map((r) => [r.topic, r.status])).toEqual([["Rates", "needs"], ["Calvin", "close"], ["Pigments", "mastered"]]);
    expect(verdict(1)).toMatch(/Outstanding/);
    expect(verdict(0.1)).toMatch(/together/);
  });
});
