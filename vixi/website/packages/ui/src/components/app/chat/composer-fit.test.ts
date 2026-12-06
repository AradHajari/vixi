import { describe, expect, it } from "vitest";
import { cutToFit, fittedChoice, isolateName } from "./composer";

describe("fittedChoice (helper placeholder on a narrow input)", () => {
  it("keeps the sentence with the cut name while a few letters of the name fit", () => {
    expect(fittedChoice(12, 30, "Clean the ol… is done. Go back to Vixi to continue.", "This helper already finished.")).toBe("Clean the ol… is done. Go back to Vixi to continue.");
  });
  it("uses the sentence without the name once only a couple of letters would fit", () => {
    expect(fittedChoice(2, 30, "Cl… was stopped. Go back to Vixi to continue.", "This helper was stopped.")).toBe("This helper was stopped.");
    expect(fittedChoice(0, 30, "Clean the old build folders was stopped. Go back…", "This helper was stopped.")).toBe("This helper was stopped.");
  });
  it("a short name kept whole is never swapped; without a fallback the cut sentence stays", () => {
    expect(fittedChoice(4, 4, "Lint is done. Go back to Vixi to continue.", "This helper already finished.")).toBe("Lint is done. Go back to Vixi to continue.");
    expect(fittedChoice(1, 30, "Message C……", undefined)).toBe("Message C……");
  });
});

describe("cutToFit (a placeholder without a name on a narrow input)", () => {
  // 1 unit per character: what fits is what is at most `n` long.
  const upTo = (n: number) => (t: string) => t.length <= n;
  it("keeps a sentence that fits as is", () => {
    expect(cutToFit("This helper’s chat isn’t available any more.", upTo(60))).toBe("This helper’s chat isn’t available any more.");
  });
  it("ends at a word with an ellipsis, never mid-letter", () => {
    expect(cutToFit("This helper’s chat isn’t available any more.", upTo(40))).toBe("This helper’s chat isn’t available any…");
    expect(cutToFit("Go back to Vixi to continue.", upTo(20))).toBe("Go back to Vixi to…");
  });
  it("drops trailing punctuation before the ellipsis and cuts a single long word by letters", () => {
    expect(cutToFit("Done. Go back now", upTo(9))).toBe("Done. Go…");
    expect(cutToFit("Supercalifragilistic", upTo(8))).toBe("Superca…");
    expect(cutToFit("Hi", upTo(0))).toBe("…");
  });
});

describe("isolateName (a name inside a plain-text placeholder)", () => {
  it("isolates the name on an RTL page or when it has RTL letters; an LTR name on an LTR page stays as is", () => {
    expect(isolateName("Check the chang…", true)).toBe("\u2068Check the chang…\u2069");
    expect(isolateName("ترجمة الشاشات", false)).toBe("\u2068ترجمة الشاشات\u2069");
    expect(isolateName("Run the UI tests", false)).toBe("Run the UI tests");
    expect(isolateName("", true)).toBe("");
  });
});
