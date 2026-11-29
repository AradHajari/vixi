import { describe, expect, it } from "vitest";
import { parseCsvLine, splitLines } from "./paged-text";

describe("paged text helpers", () => {
  it("splits on any newline and drops the trailing empty line", () => {
    expect(splitLines("a\nb\r\nc\rd\n")).toEqual(["a", "b", "c", "d"]);
    expect(splitLines("")).toEqual([]);
  });
  it("parses CSV cells with quotes, escaped quotes and separators", () => {
    expect(parseCsvLine('1,"a,b","say ""hi""",', ",")).toEqual(["1", "a,b", 'say "hi"', ""]);
    expect(parseCsvLine("x\ty\tz", "\t")).toEqual(["x", "y", "z"]);
  });
});
