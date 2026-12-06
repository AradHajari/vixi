import { describe, expect, it } from "vitest";
import {
  cardsFromCsv, cardsToCsv, csvField, gradesToCsv, htmlToText, importCards, parseAnki, parseCsv, parseDelimited, parseQuizlet, toAnkiTsv, toCsv,
} from "./io.ts";

describe("Quizlet paste", () => {
  it("reads tab-separated lines (Quizlet's default export)", () => {
    const r = parseQuizlet("Chlorophyll\tGreen pigment that absorbs light\r\nStomata\tPores for gas exchange\n\n");
    expect(r.cards).toEqual([
      { kind: "basic", front_md: "Chlorophyll", back_md: "Green pigment that absorbs light" },
      { kind: "basic", front_md: "Stomata", back_md: "Pores for gas exchange" },
    ]);
    expect(r.skipped).toBe(0);
  });
  it("detects ' - ' and comma separators and semicolon-separated cards", () => {
    expect(parseQuizlet("ATP - energy currency\nNADPH - electron carrier").cards.map((c) => c.back_md)).toEqual(["energy currency", "electron carrier"]);
    expect(parseQuizlet("a,1;b,2;c,3").cards.map((c) => [c.front_md, c.back_md])).toEqual([["a", "1"], ["b", "2"], ["c", "3"]]);
  });
  it("uses custom separators and skips bad lines", () => {
    const r = parseQuizlet("x::1 || y::2 || junk || ::3 || z::", { termSep: "::", cardSep: " || " });
    expect(r.cards.map((c) => c.front_md)).toEqual(["x", "y"]);
    expect(r.skipped).toBe(3);
    expect(r.warnings).toEqual(["Skipped 3 lines without a term and definition."]);
    expect(parseQuizlet("a\\tb", { termSep: "\\t" }).cards).toHaveLength(0);
    expect(parseQuizlet("a\tb", { termSep: "tab", cardSep: "newline" }).cards).toHaveLength(1);
    expect(parseQuizlet("a,b", { termSep: "comma", cardSep: "semicolon" }).cards).toHaveLength(1);
    expect(parseQuizlet("only").warnings).toEqual(["Skipped 1 line without a term and definition."]);
  });
  it("marks cloze cards", () => {
    expect(parseQuizlet("{{c1::Chlorophyll}} absorbs light\tpigment").cards[0]!.kind).toBe("cloze");
  });
});

describe("Anki", () => {
  it("reads headers, quoted HTML fields and tags", () => {
    const tsv = '#separator:tab\n#html:true\n#tags column:3\nWhat is <b>ATP</b>?\t"Energy<br>currency &amp; ""fuel"""\tbio cell\nsolo\n\n{{c1::Rubisco}} fixes CO2\tenzyme\t\n';
    const r = parseAnki(tsv);
    expect(r.cards).toEqual([
      { kind: "basic", front_md: "What is ATP?", back_md: "Energy\ncurrency & \"fuel\"", tags: ["bio", "cell"] },
      { kind: "cloze", front_md: "{{c1::Rubisco}} fixes CO2", back_md: "enzyme" },
    ]);
    expect(r.skipped).toBe(1);
    expect(r.warnings[0]).toMatch(/Skipped 1 note/);
  });
  it("supports other separators and html:false", () => {
    expect(parseAnki("#separator:comma\n#html:false\na <b>,b").cards).toEqual([{ kind: "basic", front_md: "a <b>", back_md: "b" }]);
    expect(parseAnki("#separator:|\na|b").cards).toHaveLength(1);
    expect(parseAnki("#tags column:x\na\tb").cards).toHaveLength(1);
    expect(parseAnki("#deck:Bio\na\tb").cards).toHaveLength(1);
  });
  it("decodes entities", () => {
    expect(htmlToText("<div>a&nbsp;b</div><p>&lt;c&gt; &#39;d&#x27; &apos;&quot; &unknown;</p>")).toBe("a b\n<c> 'd' '\" &unknown;");
  });
  it("round-trips through the TSV export", () => {
    const cards = [{ front_md: "Line 1\nLine 2", back_md: "has \"quotes\"\tand tab <tag> & amp", tags: ["a b", "c"] }, { front_md: "x", back_md: "y" }];
    const tsv = toAnkiTsv(cards);
    expect(tsv.startsWith("#separator:tab\n#html:true\n#tags column:3\n")).toBe(true);
    expect(tsv).toContain("Line 1<br>Line 2");
    const back = parseAnki(tsv).cards;
    expect(back[0]).toEqual({ kind: "basic", front_md: "Line 1\nLine 2", back_md: "has \"quotes\"\tand tab <tag> & amp", tags: ["a_b", "c"] });
    expect(back[1]).toEqual({ kind: "basic", front_md: "x", back_md: "y" });
  });
});

describe("CSV (RFC 4180)", () => {
  it("parses quotes, escaped quotes, embedded newlines and CRLF", () => {
    expect(parseCsv('a,"b,c","d ""q"""\r\n"multi\nline",,x\n')).toEqual([["a", "b,c", 'd "q"'], ["multi\nline", "", "x"]]);
    expect(parseCsv("﻿a;b\rc;d", ";")).toEqual([["a", "b"], ["c", "d"]]);
    expect(parseDelimited("a||b", "||")).toEqual([["a", "b"]]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("a,")).toEqual([["a", ""]]);
  });
  it("writes fields safely", () => {
    expect(csvField(null)).toBe("");
    expect(csvField(undefined)).toBe("");
    expect(csvField(3.5)).toBe("3.5");
    expect(csvField(-2)).toBe("-2");
    expect(csvField(NaN)).toBe("");
    expect(csvField(true)).toBe("true");
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvField("-5")).toBe("-5");
    expect(csvField("@cmd")).toBe("'@cmd");
    expect(toCsv([["a", 1], ["b\nc", null]])).toBe('a,1\r\n"b\nc",\r\n');
  });
  it("round-trips cards", () => {
    const cards = [{ kind: "basic" as const, front_md: "Q, with comma", back_md: "A \"quoted\"", tags: ["t1", "t2"] }, { kind: "cloze" as const, front_md: "{{c1::x}}", back_md: "y" }];
    const csv = cardsToCsv(cards);
    expect(csv.split("\r\n")[0]).toBe("front,back,tags,kind");
    expect(cardsFromCsv(csv).cards).toEqual([{ kind: "basic", front_md: "Q, with comma", back_md: "A \"quoted\"", tags: ["t1", "t2"] }, { kind: "cloze", front_md: "{{c1::x}}", back_md: "y" }]);
    expect(cardsToCsv([{ front_md: "a", back_md: "b" }])).toBe("front,back,tags,kind\r\na,b,,basic\r\n");
  });
  it("reads headerless and term/definition CSV", () => {
    expect(cardsFromCsv("a,b\nc,\n,d").cards).toEqual([{ kind: "basic", front_md: "a", back_md: "b" }]);
    expect(cardsFromCsv("a,b\nc,\n,d").skipped).toBe(2);
    expect(cardsFromCsv("Term;Definition\nx;y", ";").cards).toEqual([{ kind: "basic", front_md: "x", back_md: "y" }]);
    expect(cardsFromCsv("").cards).toEqual([]);
    expect(cardsFromCsv("a,b\nc").warnings).toEqual(["Skipped 1 row without both sides."]);
  });
  it("dispatches imports by format", () => {
    expect(importCards("quizlet", "a\tb").cards).toHaveLength(1);
    expect(importCards("quizlet", "a=b", "=").cards).toHaveLength(1);
    expect(importCards("anki", "a\tb").cards).toHaveLength(1);
    expect(importCards("csv", "a,b").cards).toHaveLength(1);
    expect(importCards("csv", "a\tb", "tab").cards).toHaveLength(1);
  });
});

describe("grades CSV", () => {
  it("one row per submission with per-question scores and the total", () => {
    const qs = [{ id: "q1", label: "1", points: 4 }, { id: "q2", label: "2a", points: 6 }];
    const csv = gradesToCsv(qs, [
      { studentName: "Ava Chen", status: "graded", late: false, total: 8, grades: [{ questionId: "q1", score: 3 } as never, { questionId: "q2", score: 5 } as never] },
      { studentName: "=Bo, \"B\"", status: "missing", late: true, total: null },
    ]);
    expect(csv).toBe('Student,Status,Late,Q1 (4),Q2a (6),Total (10)\r\nAva Chen,graded,no,3,5,8\r\n"\'=Bo, ""B""",missing,yes,,,\r\n');
    expect(parseCsv(csv)[2]).toEqual(["'=Bo, \"B\"", "missing", "yes", "", "", ""]);
  });
});
