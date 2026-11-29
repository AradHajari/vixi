import { describe, expect, it } from "vitest";
import {
  autoClose, calloutKind, collectDefinitions, languageLabel, mediaPathOf, normalizeMarkdown, safeUrl, splitBlocks, withDefinitions, wrapBareChem,
} from "./parse";

describe("normalizeMarkdown", () => {
  it("converts \\( \\) to $ and \\[ \\] on its own lines to a $$ block", () => {
    expect(normalizeMarkdown("So \\(x^2\\) holds.")).toBe("So $x^2$ holds.");
    expect(normalizeMarkdown("Then\n\\[\n a+b \n\\]\nok")).toBe("Then\n$$\na+b\n$$\nok");
    expect(normalizeMarkdown("\\[ E = mc^2 \\]")).toBe("$$\nE = mc^2\n$$");
  });
  it("keeps mid-sentence \\[ \\] inline", () => {
    expect(normalizeMarkdown("where \\[x\\] is it")).toBe("where $$x$$ is it");
  });
  it("skips code fences and inline code", () => {
    const src = "```\n\\(a\\) $5\n```\nand `\\(b\\)` and \\(c\\)";
    expect(normalizeMarkdown(src)).toBe("```\n\\(a\\) $5\n```\nand `\\(b\\)` and $c$");
  });
  it("leaves $$ blocks alone", () => {
    const src = "$$\n\\(x\\) $ y\n$$";
    expect(normalizeMarkdown(src)).toBe(src);
  });
  it("escapes currency dollars but keeps real inline math", () => {
    expect(normalizeMarkdown("It costs $5 and $10.")).toBe("It costs \\$5 and \\$10.");
    expect(normalizeMarkdown("Let $x = 2$ and $y$.")).toBe("Let $x = 2$ and $y$.");
    expect(normalizeMarkdown("Price: $12")).toBe("Price: \\$12");
    expect(normalizeMarkdown("already \\$5")).toBe("already \\$5");
  });
  it("turns one-line $$x$$ into a display block", () => {
    expect(normalizeMarkdown("$$ a^2 + b^2 $$")).toBe("$$\na^2 + b^2\n$$");
  });
  it("rewrites MEDIA lines into links", () => {
    expect(normalizeMarkdown("Here:\nMEDIA:/opt/data/out/report v2.pdf")).toBe(
      `Here:\n[report v2.pdf](hermes-media:${encodeURIComponent("/opt/data/out/report v2.pdf")})`,
    );
  });
});

describe("splitBlocks", () => {
  it("splits at blank lines", () => {
    expect(splitBlocks("# A\n\npara one\nline two\n\n\npara two")).toEqual(["# A", "para one\nline two", "para two"]);
  });
  it("keeps code fences with blank lines together", () => {
    expect(splitBlocks("a\n\n```py\nx = 1\n\ny = 2\n```\n\nb")).toEqual(["a", "```py\nx = 1\n\ny = 2\n```", "b"]);
  });
  it("keeps $$ blocks together", () => {
    expect(splitBlocks("$$\na\n\nb\n$$\n\nc")).toEqual(["$$\na\n\nb\n$$", "c"]);
  });
  it("keeps loose lists and indented continuations together", () => {
    expect(splitBlocks("1. one\n\n2. two\n\n   more of two\n\nafter")).toEqual(["1. one\n\n2. two\n\n   more of two", "after"]);
  });
  it("treats an unterminated fence as one growing block", () => {
    expect(splitBlocks("intro\n\n```ts\nconst a = 1;\n\nconst b")).toEqual(["intro", "```ts\nconst a = 1;\n\nconst b"]);
  });
  it("round-trips the content", () => {
    const src = "a\n\n- x\n- y\n\n> q\n\n| a | b |\n|---|---|\n| 1 | 2 |";
    expect(splitBlocks(src).join("\n\n")).toBe(src);
  });
});

describe("autoClose tables", () => {
  it("shows a header-only table as a table and completes a half delimiter row", () => {
    expect(autoClose("| a | b |")).toBe("| a | b |\n| --- | --- |");
    expect(autoClose("| a | b | c |\n|---|--")).toBe("| a | b | c |\n| --- | --- | --- |");
    expect(autoClose("| a | b |\n|---|---|\n| 1 | 2")).toBe("| a | b |\n|---|---|\n| 1 | 2");
    expect(autoClose("plain | text")).toBe("plain | text");
  });
});

describe("autoClose", () => {
  it("closes an open fence with the same marker", () => {
    expect(autoClose("````ts\nlet a")).toBe("````ts\nlet a\n````");
    expect(autoClose("~~~\nx")).toBe("~~~\nx\n~~~");
  });
  it("closes an open $$", () => {
    expect(autoClose("$$\n\\int x")).toBe("$$\n\\int x\n$$");
  });
  it("leaves closed blocks alone", () => {
    expect(autoClose("```\nx\n```")).toBe("```\nx\n```");
    expect(autoClose("text")).toBe("text");
  });
});

describe("definitions", () => {
  it("collects footnotes in reference order and link defs", () => {
    const d = collectDefinitions("See[^b] and[^a].\n\n[^a]: Alpha\n[^b]: Beta\n  more\n\n[site]: https://x.dev\n\n```\n[^c]: no\n```");
    expect(d.footnotes).toEqual(["b", "a"]);
    expect(d.footnoteDefs).toBe("[^a]: Alpha\n\n[^b]: Beta\n  more");
    expect(d.defs).toContain("[site]: https://x.dev");
    expect(d.defs).not.toContain("[^c]");
  });
  it("appends defs only to blocks with brackets", () => {
    expect(withDefinitions("plain", "[x]: y")).toBe("plain");
    expect(withDefinitions("see [x]", "[x]: y")).toBe("see [x]\n\n[x]: y");
  });
});

describe("safeUrl", () => {
  it("blocks javascript: and data: links", () => {
    expect(safeUrl("javascript:alert(1)", "href", { tagName: "a" })).toBe("");
    expect(safeUrl("data:text/html;base64,PHNjcmlwdD4=", "href", { tagName: "a" })).toBe("");
    expect(safeUrl("data:image/png;base64,iVBORw0KGgo=", "href", { tagName: "a" })).toBe("");
  });
  it("allows data:image for img src", () => {
    expect(safeUrl("data:image/png;base64,iVBORw0KGgo=", "src", { tagName: "img" })).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(safeUrl("data:image/svg+xml;base64,PHN2Zz4=", "src", { tagName: "img" })).toContain("data:image/svg+xml");
  });
  it("allows media finder download and title card links, strictly", () => {
    expect(safeUrl("hermes-download:m_0123456789", "href")).toBe("hermes-download:m_0123456789");
    expect(safeUrl("hermes-title:w_abcdef0123", "href")).toBe("hermes-title:w_abcdef0123");
    expect(safeUrl("hermes-download:m_01234567890", "href")).toBe("");
    expect(safeUrl("hermes-title:javascript:alert(1)", "href")).toBe("");
  });

  it("allows hermes-file ids and hermes-media paths", () => {
    expect(safeUrl("hermes-file:f_abcdefghijklmnopqrst", "href")).toBe("hermes-file:f_abcdefghijklmnopqrst");
    expect(safeUrl("hermes-file:../etc", "href")).toBe("");
    expect(safeUrl("hermes-media:%2Fopt%2Fa.png", "href")).toBe("hermes-media:%2Fopt%2Fa.png");
    expect(mediaPathOf("hermes-media:%2Fopt%2Fa.png")).toBe("/opt/a.png");
  });
  it("keeps normal links", () => {
    expect(safeUrl("https://tavix.dev/a?b=1", "href")).toBe("https://tavix.dev/a?b=1");
    expect(safeUrl("mailto:a@b.c", "href")).toBe("mailto:a@b.c");
    expect(safeUrl("#fn-1", "href")).toBe("#fn-1");
  });
});

describe("labels", () => {
  it("maps languages and callouts", () => {
    expect(languageLabel("py")).toBe("Python");
    expect(languageLabel("zig")).toBe("zig");
    expect(calloutKind("[!WARNING] careful")).toBe("warning");
    expect(calloutKind("[!nope]")).toBeNull();
  });
});

describe("currency next to math", () => {
  it("escapes prices on a line that also has math", () => {
    expect(normalizeMarkdown("It costs $5 per seat and $12, and \\(E\\) or $a^2$.")).toBe("It costs \\$5 per seat and \\$12, and $E$ or $a^2$.");
  });
});

describe("normalizeMarkdown in document mode", () => {
  it("leaves MEDIA lines as plain text so a previewed file never resolves or copies paths", () => {
    expect(normalizeMarkdown("MEDIA:/opt/data/x.png")).toContain("hermes-media:");
    expect(normalizeMarkdown("MEDIA:/opt/data/x.png", { media: false })).not.toContain("hermes-media:");
    expect(normalizeMarkdown("MEDIA:/opt/data/x.png", { media: false })).toContain("/opt/data/x.png");
  });
});

describe("wrapBareChem", () => {
  it("wraps a bare \\ce{} / \\pu{} in prose as inline math", () => {
    expect(wrapBareChem("Water is \\ce{H2O}.")).toBe("Water is $$\\ce{H2O}$$.");
    expect(wrapBareChem("\\ce{Fe^{3+}} and \\pu{25 mL}")).toBe("$$\\ce{Fe^{3+}}$$ and $$\\pu{25 mL}$$");
  });
  it("leaves math, code and unbalanced braces alone", () => {
    expect(wrapBareChem("so $\\ce{H2O}$ ok")).toBe("so $\\ce{H2O}$ ok");
    expect(wrapBareChem("so $$\\ce{A <=> B}$$ ok")).toBe("so $$\\ce{A <=> B}$$ ok");
    expect(wrapBareChem("type `\\ce{H2O}` here")).toBe("type `\\ce{H2O}` here");
    expect(wrapBareChem("```\n\\ce{H2O}\n```")).toBe("```\n\\ce{H2O}\n```");
    expect(wrapBareChem("streaming \\ce{H2")).toBe("streaming \\ce{H2");
    expect(wrapBareChem("price \\$5 and \\cent{x}")).toBe("price \\$5 and \\cent{x}");
  });
  it("still wraps after a stray backtick", () => {
    expect(wrapBareChem("a ` b \\ce{CO2}")).toBe("a ` b $$\\ce{CO2}$$");
  });
});
