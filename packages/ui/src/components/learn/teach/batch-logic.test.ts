import { describe, expect, it } from "vitest";
import type { BatchSummary } from "@hermes/protocol";
import { createTranslator } from "../../../lib/i18n/format";
import messages from "../../../../../../apps/app-assets/messages/app/en.json";
import { exportName, feedbackText, passbackLine, statsLine } from "./batch-logic";

const t = createTranslator("en", messages, "app.learn.teach.batch");

describe("batch helpers", () => {
  it("stats line", () => {
    const s = { stats: { graded: 2, total: 3, mean: 7.5, median: 7.5 } } as BatchSummary;
    expect(statsLine(s)).toBe("2 of 3 graded · mean 7.5 · median 7.5");
    expect(statsLine(s, t)).toBe("2 of 3 graded · mean 7.5 · median 7.5");
    expect(statsLine({ stats: { graded: 0, total: 3, mean: null, median: null } } as BatchSummary)).toBe("0 of 3 graded");
  });
  it("export names", () => {
    expect(exportName("Linear Equations: Worksheet", "grades.csv")).toBe("Linear Equations_ Worksheet grades.csv");
    expect(exportName("", "feedback.pdf")).toBe("grades feedback.pdf");
  });
  it("feedback text", () => {
    const a = { title: "Quiz 3", points: 10, questions: [{ id: "q1", label: "1", prompt_md: "", points: 6 }, { id: "q2", label: "2", prompt_md: "", points: 4 }] };
    const t = feedbackText(a, { studentName: "Ava", total: 8, grades: [{ id: "g", submissionId: "s", questionId: "q1", score: 6, max: 6, status: "approved", appliedItems: [], adjustments: [], feedbackMd: "Great work.", aiConfidence: null }] });
    expect(t).toBe("Quiz 3: Ava\nTotal: 8 / 10\nQuestion 1: 6 / 6. Great work.\nQuestion 2: – / 4");
  });
  it("passback line", () => {
    expect(passbackLine({ sent: 2, failed: [{ submissionId: "a", error: "not_reviewed" }] }, "classroom", t)).toBe("Sent 2 grades to Google Classroom · 1 not approved yet");
    expect(passbackLine({ sent: 0, failed: [] }, "canvas", t)).toBe("Nothing sent to Canvas");
  });
});
