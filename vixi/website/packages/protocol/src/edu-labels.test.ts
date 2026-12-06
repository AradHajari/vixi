import { describe, expect, it } from "vitest";
import { AssignmentQuestion, questionLabel } from "./edu";

describe("questionLabel", () => {
  it.each([
    ["Q1", "1"], ["q 2", "2"], ["Question 2a", "2a"], ["Qu.3", "3"], ["#4", "4"], ["Q.5", "5"], ["Q: 6", "6"],
    ["Question 3(ii)", "3(ii)"], [" 1 ", "1"], ["1", "1"], ["2a", "2a"], ["Quiz", "Quiz"], ["Q", "Q"], ["A1", "A1"], ["F1", "F1"],
  ])("%s → %s", (raw, want) => {
    expect(questionLabel(raw)).toBe(want);
  });
  it("is idempotent", () => {
    for (const raw of ["Q1", "Question 2a", "#4", "Quiz", "1"]) expect(questionLabel(questionLabel(raw))).toBe(questionLabel(raw));
  });
  it("normalises labels on parse", () => {
    expect(AssignmentQuestion.parse({ id: "q1", label: "Q1", prompt_md: "Solve", points: 4 }).label).toBe("1");
  });
});
