import { describe, expect, it } from "vitest";
import { highlightSegments, trimReference, analyzePaper, findAbstract, findReferences, flattenOutline, joinHyphenated, linesOf, looksLikePaper, pageOfLink, searchPages, type Line, type TextRun } from "./paper";

const L = (text: string, size = 10, y = 0, page = 1): Line => ({ text, size, y, page });

describe("linesOf", () => {
  it("groups runs on a baseline, left to right, top to bottom", () => {
    const runs: TextRun[] = [
      { str: "world", size: 10, x: 60, y: 100 }, { str: "Hello ", size: 10, x: 10, y: 100.5 }, { str: "Second", size: 10, x: 10, y: 120 },
    ];
    expect(linesOf(runs, 1).map((l) => l.text)).toEqual(["Hello world", "Second"]);
  });
});

describe("paper", () => {
  const first = [
    L("arXiv:1706.03762v7", 8, 10), L("Attention Is All You Need", 17, 60), L("Ashish Vaswani, Noam Shazeer", 11, 90), L("Google Brain", 9, 105),
    L("Abstract", 10, 140), L("The dominant sequence transduction models are based on complex recurrent or convolutional neural net-", 10, 155),
    L("works that include an encoder and a decoder. We propose a new simple network architecture, the Transformer.", 10, 167),
    L("1 Introduction", 12, 200),
  ];
  const p2 = [L("2 Background", 12, 20, 2), L("Figure 1: The Transformer model architecture.", 9, 300, 2), L("with two lines", 9, 310, 2)];
  const refs = [L("References", 12, 20, 3), L("[1] Jimmy Ba. Layer normalization. arXiv preprint, 2016.", 9, 40, 3), L("[2] Dzmitry Bahdanau. Neural machine translation by jointly learning.", 9, 52, 3),
    L("[3] Denny Britz. Massive exploration of neural machine translation.", 9, 64, 3), L("[4] Kyunghyun Cho. Learning phrase representations using RNN.", 9, 76, 3)];
  const paper = analyzePaper([first, p2, refs]);
  it("finds title, authors, abstract", () => {
    expect(paper.title).toBe("Attention Is All You Need");
    expect(paper.authors).toEqual(["Ashish Vaswani", "Noam Shazeer"]);
    expect(paper.abstract).toContain("neural networks that include");
    expect(paper.abstract).not.toContain("Introduction");
  });
  it("finds sections, figures and references", () => {
    expect(paper.sections.map((s) => s.title)).toContain("2 Background");
    expect(paper.figures).toEqual([{ label: "Figure 1", caption: "The Transformer model architecture. with two lines", page: 2 }]);
    expect(paper.references).toHaveLength(4);
    expect(paper.references[0]).toMatchObject({ n: 1, page: 3 });
  });
  it("looksLikePaper needs structure", () => {
    expect(looksLikePaper({ ...paper, abstract: "x".repeat(200) })).toBe(true);
    expect(looksLikePaper({ ...paper, abstract: "short" })).toBe(false);
  });
  it("no abstract -> empty", () => { expect(findAbstract([L("Hello")])).toBe(""); expect(findReferences([[L("x")]])).toEqual([]); });
});

describe("helpers", () => {
  it("joins hyphenation", () => { expect(joinHyphenated(["neu-", "ral nets", "are"])).toBe("neural nets are");
    expect(joinHyphenated(["English-", "to-German task"])).toBe("English-to-German task"); });
  it("page links", () => {
    expect(pageOfLink("hermes-file:f_abc#page=4")).toBe(4);
    expect(pageOfLink("hermes-file:f_abc#p=12")).toBe(12);
    expect(pageOfLink("hermes-file:f_abc#page=0")).toBeNull();
    expect(pageOfLink("hermes-file:f_abc")).toBeNull();
  });
  it("search is case and accent blind", () => {
    const hits = searchPages(["Café au lait", "no match", "CAFE again cafe"], "cafe");
    expect(hits.map((h) => h.page)).toEqual([1, 3, 3]);
    expect(searchPages(["abc"], "a")).toEqual([]);
  });
  it("flattens an outline", async () => {
    const out = await flattenOutline([{ title: "A", dest: 1, items: [{ title: "A.1", dest: 2 }] }, { title: "B", dest: 9 }], async (d) => (d === 9 ? null : Number(d)));
    expect(out).toEqual([{ title: "A", page: 1, depth: 0 }, { title: "A.1", page: 2, depth: 1 }]);
  });
});

describe("highlight and references", () => {
  it("segments hits, accent blind", () => {
    expect(highlightSegments("Café and cafe", "CAFE")).toEqual([{ text: "Café", hit: true }, { text: " and ", hit: false }, { text: "cafe", hit: true }]);
    expect(highlightSegments("nothing", "zz")).toEqual([{ text: "nothing", hit: false }]);
    expect(highlightSegments("abc", "a")).toEqual([{ text: "abc", hit: false }]);
  });
  it("cuts a last reference that ran into an appendix", () => {
    const r = "Muhua Zhu. Fast and accurate shift-reduce constituent parsing. In Proceedings of the 51st Annual Meeting of the ACL (Volume 1: Long Papers), pages 434-443. ACL, August 2013. 12 Attention Visualizations Input-Input Layer5 It is in this spirit that a majority of American governments have passed new laws";
    expect(trimReference(r).endsWith("2013.")).toBe(true);
    expect(trimReference("Short ref. 2015.")).toBe("Short ref. 2015.");
  });
});
