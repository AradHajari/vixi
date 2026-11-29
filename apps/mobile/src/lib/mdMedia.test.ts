import { Lexer, type Token, type Tokens } from "marked";
import { describe, expect, it } from "vitest";
import { eduLink } from "@hermes/client/edu";
import { mediaOf } from "./mdMedia";

const lex = (md: string) => new Lexer({ gfm: true, breaks: true }).lex(md);
const firstInline = (md: string): Token[] => {
  const t = lex(md)[0]!;
  if (t.type === "list") return (t as Tokens.List).items[0]!.tokens.flatMap((x) => (x as Tokens.Paragraph).tokens ?? []);
  return (t as Tokens.Paragraph).tokens;
};

describe("mediaOf", () => {
  it("lifts a file link from a tight bullet item", () => {
    const m = mediaOf(firstInline("- [a.pdf](hermes-file:f_abcdefghijklmnopqrst)\n- [b.csv](hermes-file:f_uvwxyz2345abcdefghij)"));
    expect(m.files).toEqual([{ id: "f_abcdefghijklmnopqrst", name: "a.pdf" }]);
    expect(m.onlyMedia).toBe(true);
  });
  it("lifts a bold-wrapped link but keeps the sentence", () => {
    const m = mediaOf(firstInline("**[a.pdf](hermes-file:f_abcdefghijklmnopqrst)** notes"));
    expect(m.files).toHaveLength(1);
    expect(m.onlyMedia).toBe(false);
  });
  it("dedupes the same file linked twice", () => {
    const m = mediaOf(firstInline("[a.pdf](hermes-file:f_abcdefghijklmnopqrst) and [again](hermes-file:f_abcdefghijklmnopqrst)"));
    expect(m.files).toHaveLength(1);
  });
  it("leaves ordinary links alone", () => {
    const m = mediaOf(firstInline("[site](https://example.com)"));
    expect(m.files).toHaveLength(0);
    expect(m.onlyMedia).toBe(false);
  });
  it("collects hermes-media paths and lesson links", () => {
    const m = mediaOf(firstInline("[plot.png](hermes-media:%2Ftmp%2Fplot.png)"));
    expect(m.paths).toEqual(["/tmp/plot.png"]);
    const e = mediaOf(firstInline(`[Quiz](${eduLink("quiz", "0123abcd-0123-4abc-8def-0123456789ab")})`));
    expect(e.edu).toHaveLength(1);
  });
});

describe("list items (Markdown inList path)", () => {
  it("every tight bullet yields its own file for a chip", () => {
    const l = lex("- [a.pdf](hermes-file:f_abcdefghijklmnopqrst)\n- [b.csv](hermes-file:f_uvwxyz2345abcdefghij)")[0] as Tokens.List;
    const got = l.items.map((it) => mediaOf(it.tokens.flatMap((x) => (x as Tokens.Text).tokens ?? [])).files.map((f) => f.name));
    expect(got).toEqual([["a.pdf"], ["b.csv"]]);
  });
});
