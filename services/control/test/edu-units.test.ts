// Pure units: FSRS, answer checking, roster matching, grade validation, chunking, import/export helpers, SigV4.
import { questionScore, type QuizQuestion } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { chunkText } from "../src/routes/edu-internal";
import { checkAnswer, mathEquivalent, parseNumber } from "../src/services/edu/check";
import { deckAnki, mdToHtml, quizMarkdown } from "../src/services/edu/export";
import { forgettingCurve, fsrsNext, fsrsPreview } from "../src/services/edu/fsrs";
import { jaroWinkler, matchRoster, validateGrade } from "../src/services/edu/grader";
import { csvCell, importCards, parseCsv } from "../src/services/edu/importer";
import { topicKey } from "../src/services/edu/progress";

const T0 = new Date("2026-10-15T12:00:00Z");
const q = (o: Partial<QuizQuestion> & Pick<QuizQuestion, "kind">): QuizQuestion => ({ id: "q1", prompt_md: "?", points: 2, ...o });

describe("FSRS-5 (shared @hermes/client/edu scheduler)", () => {
  it("new cards: Again/Hard/Good stay in learning minutes apart, Easy graduates to days", () => {
    const p = fsrsPreview(null, T0);
    const mins = [1, 2, 3].map((r) => (Date.parse(p[r as 1 | 2 | 3]) - T0.getTime()) / 60_000);
    expect(mins).toEqual([1, 5.5, 10]);
    const easy = fsrsNext(null, 4, T0);
    expect(easy.state).toBe("review");
    expect(easy.scheduledDays).toBeGreaterThanOrEqual(10);
  });
  it("graduates, grows intervals on Good, lapses on Again", () => {
    let s = fsrsNext(null, 3, T0);
    s = fsrsNext(s, 3, new Date(T0.getTime() + 10 * 60_000));
    expect(s.state).toBe("review");
    const first = s.scheduledDays;
    const later = fsrsNext(s, 3, new Date(Date.parse(s.due)));
    expect(later.scheduledDays).toBeGreaterThan(first);
    expect(later.stability).toBeGreaterThan(s.stability);
    const lapse = fsrsNext(later, 1, new Date(Date.parse(later.due)));
    expect(lapse.state).toBe("relearning");
    expect(lapse.lapses).toBe(1);
    expect(lapse.stability).toBeLessThan(later.stability);
    expect(lapse.reps).toBe(4);
  });
  it("difficulty stays within 1..10 and Easy < Good < Hard intervals ordering holds", () => {
    let s = fsrsNext(null, 1, T0);
    for (let i = 0; i < 20; i++) s = fsrsNext(s, 1, new Date(Date.parse(s.due)));
    expect(s.difficulty).toBeLessThanOrEqual(10);
    const r = fsrsNext(fsrsNext(null, 3, T0), 3, new Date(T0.getTime() + 600_000));
    const at = new Date(Date.parse(r.due));
    const p = fsrsPreview(r, at);
    expect(Date.parse(p[2])).toBeLessThanOrEqual(Date.parse(p[3]));
    expect(Date.parse(p[3])).toBeLessThan(Date.parse(p[4]));
    expect(forgettingCurve(0, 5)).toBe(1);
    expect(forgettingCurve(5, 5)).toBeCloseTo(0.9, 2);
  });
});

describe("answer checking", () => {
  it("mcq / multi / truefalse / order", () => {
    expect(checkAnswer(q({ kind: "mcq", answer: "b", choices: [{ id: "a", md: "A" }, { id: "b", md: "B" }] }), "b")).toMatchObject({ correct: true, score: 2, expected: "B" });
    expect(checkAnswer(q({ kind: "mcq", answer: "b" }), "a").correct).toBe(false);
    expect(checkAnswer(q({ kind: "multi", answer: ["a", "c"] }), ["c", "a"]).correct).toBe(true);
    expect(checkAnswer(q({ kind: "multi", answer: ["a", "c"] }), ["a"]).correct).toBe(false);
    expect(checkAnswer(q({ kind: "truefalse", answer: true }), "true").correct).toBe(true);
    expect(checkAnswer(q({ kind: "truefalse", answer: false }), true).correct).toBe(false);
    expect(checkAnswer(q({ kind: "order", answer: ["x", "y", "z"] }), ["x", "y", "z"]).correct).toBe(true);
    expect(checkAnswer(q({ kind: "order", answer: ["x", "y", "z"] }), ["y", "x", "z"]).correct).toBe(false);
  });
  it("fill accepts variants case/space-insensitively", () => {
    const f = q({ kind: "fill", answer: "Mitochondria", accept: ["the mitochondrion"] });
    expect(checkAnswer(f, "  mitochondria. ").correct).toBe(true);
    expect(checkAnswer(f, "The   Mitochondrion").correct).toBe(true);
    expect(checkAnswer(f, "ribosome").correct).toBe(false);
  });
  it("numeric with tolerance, units, fractions and thousands separators", () => {
    expect(checkAnswer(q({ kind: "numeric", answer: 9.81, tolerance: 0.05, unit: "m/s^2" }), "9.8 m/s^2").correct).toBe(true);
    expect(checkAnswer(q({ kind: "numeric", answer: 9.81, tolerance: 0.05 }), "9.8 m/s^2").correct).toBe(false);
    expect(checkAnswer(q({ kind: "numeric", answer: 9.81, tolerance: 0.005 }), "9.8").correct).toBe(false);
    expect(checkAnswer(q({ kind: "numeric", answer: 0.5 }), "1/2").correct).toBe(true);
    expect(checkAnswer(q({ kind: "numeric", answer: 1200 }), "1,200").correct).toBe(true);
    expect(checkAnswer(q({ kind: "numeric", answer: 3 }), "three").correct).toBe(false);
    expect(parseNumber("-2.5e3")).toEqual({ value: -2500, unit: "" });
  });
  it("math equivalence (ascii + LaTeX, implicit multiplication, functions)", () => {
    expect(mathEquivalent("2x+2", "2(x+1)").equivalent).toBe(true);
    expect(mathEquivalent("x^2-1", "(x-1)(x+1)").equivalent).toBe(true);
    expect(mathEquivalent("\\frac{1}{2}x", "x/2").equivalent).toBe(true);
    expect(mathEquivalent("sin(x)^2+cos(x)^2", "1").equivalent).toBe(true);
    expect(mathEquivalent("2sqrt(x)", "\\sqrt{4x}").equivalent).toBe(true);
    expect(mathEquivalent("y = 3x", "3x").equivalent).toBe(true);
    expect(mathEquivalent("x^2", "2x").equivalent).toBe(false);
    expect(mathEquivalent("x+1", "x+").equivalent).toBe(false);
    expect(mathEquivalent("e^x", "exp(x)").equivalent).toBe(true);
    expect(checkAnswer(q({ kind: "math", answer: "pi r^2" }), "r^2 pi").correct).toBe(true);
  });
  it("short answers need the judge", () => {
    expect(checkAnswer(q({ kind: "short", expected_md: "Light energy" }), "sun")).toMatchObject({ needsJudge: true, score: 0, max: 2 });
  });
});

describe("score rule (contract §1.2)", () => {
  it("deduction rubric starts at max, credit at 0, clamps to [0, max]", () => {
    const ded = [{ points: -2, kind: "deduction" as const }, { points: -5, kind: "deduction" as const }];
    expect(questionScore(4, ded, [ded[0]!], [])).toBe(2);
    expect(questionScore(4, ded, ded, [])).toBe(0);
    expect(questionScore(4, ded, [], [{ points: 1 }])).toBe(4);
    const cred = [{ points: 1, kind: "credit" as const }, { points: 2, kind: "credit" as const }];
    expect(questionScore(4, cred, cred, [{ points: 0.5 }])).toBe(3.5);
  });
});

describe("roster matching (Jaro-Winkler ≥ 0.88, unique)", () => {
  const roster = [{ id: "1", name: "Maria Garcia" }, { id: "2", name: "Mario Garza" }, { id: "3", name: "Liam O'Brien" }, { id: "4", name: "Ava Chen" }];
  it("jaroWinkler basics", () => {
    expect(jaroWinkler("martha", "marhta")).toBeCloseTo(0.961, 3);
    expect(jaroWinkler("", "x")).toBe(0);
    expect(jaroWinkler("abc", "abc")).toBe(1);
  });
  it("matches handwriting-ish variants and Last, First; refuses ambiguous or weak", () => {
    expect(matchRoster("Liam OBrien", roster)).toBe("3");
    expect(matchRoster("Chen, Ava", roster)).toBe("4");
    expect(matchRoster("ava chen", roster)).toBe("4");
    expect(matchRoster("Mari Garc", roster)).toBeNull(); // close to two students
    expect(matchRoster("Zed", roster)).toBeNull();
    expect(matchRoster(null, roster)).toBeNull();
  });
});

describe("grade validation (contract §6)", () => {
  const rubric = [{ id: "r1" }, { id: "r2" }] as never[];
  it("accepts valid output and clamps confidence", () => {
    const v = validateGrade({ applied_item_ids: ["r1", "r1"], adjustments: [{ points: -1, reason: "units", page: 1, box: [0.1, 0.2, 0.3, 0.1] }], feedback_md: "ok", confidence: 3 }, rubric, 2);
    expect(v.applied_item_ids).toEqual(["r1"]);
    expect(v.confidence).toBe(1);
  });
  it("rejects unknown items, boxes outside 0..1 and pages out of range", () => {
    expect(() => validateGrade({ applied_item_ids: ["nope"] }, rubric, 1)).toThrow(/unknown rubric item/);
    expect(() => validateGrade({ applied_item_ids: [], adjustments: [{ points: 1, reason: "", box: [0, 0, 1.5, 0] }] }, rubric, 1)).toThrow(/0..1/);
    expect(() => validateGrade({ applied_item_ids: [], adjustments: [{ points: 1, reason: "", page: 3 }] }, rubric, 1)).toThrow(/page/);
    expect(() => validateGrade(null, rubric, 1)).toThrow();
  });
  it("item_anchors: one per applied item, unapplied dropped, unknown ids and bad boxes rejected", () => {
    const v = validateGrade({
      applied_item_ids: ["r1"], confidence: 0.7,
      item_anchors: [{ item_id: "r1", page: 2, box: [0.1, 0.2, 0.3, 0.05] }, { item_id: "r1", page: 1, box: [0, 0, 0.1, 0.1] }, { item_id: "r2", page: 1, box: [0, 0, 0.1, 0.1] }],
    }, rubric, 2);
    expect(v.item_anchors).toEqual([{ itemId: "r1", page: 2, box: [0.1, 0.2, 0.3, 0.05] }]);
    expect(validateGrade({ applied_item_ids: ["r1"] }, rubric, 1).item_anchors).toEqual([]);
    expect(() => validateGrade({ applied_item_ids: ["r1"], item_anchors: [{ item_id: "zz", page: 1, box: [0, 0, 0.1, 0.1] }] }, rubric, 1)).toThrow(/unknown rubric item/);
    expect(() => validateGrade({ applied_item_ids: ["r1"], item_anchors: [{ item_id: "r1", page: 1, box: [0, 0, 1.2, 0.1] }] }, rubric, 1)).toThrow(/0..1/);
    expect(() => validateGrade({ applied_item_ids: ["r1"], item_anchors: [{ item_id: "r1", page: 4, box: [0, 0, 0.1, 0.1] }] }, rubric, 2)).toThrow(/page/);
  });
});

describe("chunking, topics, import and export helpers", () => {
  it("chunks long text with overlap and keeps short text whole", () => {
    expect(chunkText("short")).toEqual(["short"]);
    const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} talks about photosynthesis and light.`).join(" ");
    const parts = chunkText(long, 500, 80);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.every((p) => p.length <= 500)).toBe(true);
    expect(chunkText("   ")).toEqual([]);
  });
  it("topicKey normalizes", () => {
    expect(topicKey("  Chain Rule (Calculus)! ")).toBe("chain-rule-calculus");
    expect(topicKey("Énergie")).toBe("energie");
    expect(topicKey("")).toBeNull();
  });
  it("imports quizlet, anki and csv", () => {
    expect(importCards("quizlet", "cat\tgato\ndog\tperro\nbad line")).toHaveLength(2);
    expect(importCards("quizlet", "a - b\nc - d", " - ")[1]).toMatchObject({ front_md: "c", back_md: "d" });
    const anki = importCards("anki", "#separator:tab\n#html:true\n#tags column:3\n<b>H2O</b>\twater<br>liquid\tchem basics\n{{c1::Paris}} is in France\tgeo\t");
    expect(anki[0]).toMatchObject({ front_md: "H2O", back_md: "water\nliquid", tags: ["chem", "basics"] });
    expect(anki[1]!.kind).toBe("cloze");
    const csv = importCards("csv", 'term,definition,tags\n"a, b","line1\nline2",x\nc,d,');
    expect(csv).toEqual([{ kind: "basic", front_md: "a, b", back_md: "line1\nline2", tags: ["x"] }, { kind: "basic", front_md: "c", back_md: "d", tags: undefined }]);
    expect(parseCsv('x,"y ""q"""\r\n')).toEqual([["x", 'y "q"']]);
  });
  it("csv cells neutralize formulas but keep numbers", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvCell(-3)).toBe("-3");
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });
  it("markdown → html escapes HTML and keeps math for KaTeX", () => {
    const h = mdToHtml("# T <script>\n\n**bold** and $a<b$ and [x](javascript:alert(1)) [ok](https://e.com)\n\n- one\n- two\n\n```\n<b>\n```");
    expect(h).not.toContain("<script>");
    expect(h).toContain("&lt;script&gt;");
    expect(h).toContain("<strong>bold</strong>");
    expect(h).toContain("$a&lt;b$");
    expect(h).not.toContain('href="javascript');
    expect(h).toContain('<a href="https://e.com">ok</a>');
    expect(h).toContain("<ul><li>one</li>".replace("<ul><li>", "<ul>\n<li>"));
    expect(h).toContain("<pre><code>&lt;b&gt;");
  });
  it("quiz markdown includes the key only when asked; anki has a header", () => {
    const qs: QuizQuestion[] = [{ id: "1", kind: "mcq", prompt_md: "2+2?", points: 1, choices: [{ id: "a", md: "3" }, { id: "b", md: "4" }], answer: "b", explanation_md: "basic" }];
    expect(quizMarkdown("Q", qs, false)).not.toContain("Answer key");
    expect(quizMarkdown("Q", qs, true)).toContain("**1.** 4 — basic");
    expect(deckAnki([{ front_md: "a\tb", back_md: "c\nd", tags: ["t"] }])).toBe("#separator:tab\n#html:false\n#tags column:3\na b\tc d\tt\n");
  });
});

describe("feedback PDF math (MathJax → PNG)", () => {
  it("typesets inline and display TeX as baseline images, keeps prices and broken TeX as text", async () => {
    const { typesetHtml } = await import("../src/services/edu/math");
    const html = mdToHtml("Roots of $x^2-5x+6=0$:\n\n$$x=\\frac{5\\pm 1}{2}$$\n\nIt costs $5 and $10. Bad $\\frac{1}{$.");
    const out = await typesetHtml(html);
    const imgs = out.match(/<img [^>]*src="data:image\/png;base64,[^"]+"/g) ?? [];
    expect(imgs).toHaveLength(2);
    expect(out).toContain('alt="x^2-5x+6=0"');
    expect(out).toMatch(/<div class="mdisp"><img /);
    expect(out).toContain("costs $5 and $10");
    expect(out).toContain('<code class="m">\\frac{1}{</code>');
    expect(out).not.toMatch(/\$x\^2/);
  });
});
