import { beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./markdown";
import { loadHeavy } from "./markdown/heavy";

const render = (text: string, streaming = false) => renderToStaticMarkup(createElement(Markdown, { text, streaming }));
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("Markdown soft line breaks", () => {
  // Missing i18n keys log through console.error in a bare render; they are not what these tests check.
  // KaTeX / highlight.js load on their own in the app (markdown/heavy.ts): load them up front here.
  beforeAll(async () => { vi.spyOn(console, "error").mockImplementation(() => {}); await loadHeavy(); });

  it("keeps one number per line (BUG-DEVB-2)", () => {
    const html = render(Array.from({ length: 40 }, (_, i) => i + 1).join("\n"));
    expect(count(html, "<p")).toBe(1);
    expect(count(html, "<br")).toBe(39);
    expect(html).toMatch(/<br\/>\s*40<\/p>/);
  });

  it("still splits paragraphs on a blank line", () => {
    const html = render("a\nb\n\nc");
    expect(count(html, "<p")).toBe(2);
    expect(count(html, "<br")).toBe(1);
    expect(html.split("</p>")[0]).toContain("<br");
  });

  it("gives one break per line when hard and soft breaks mix", () => {
    expect(count(render("a  \nb\nc"), "<br")).toBe(2);
  });

  it("leaves fenced code alone", () => {
    const html = render("```js\nconst a = 1;\nconst b = 2;\n```");
    expect(html).not.toContain("<br");
    expect(html).toContain('data-lined="true"');
    expect(count(html, 'class="md-line"')).toBe(2);
  });

  it("leaves display and inline math alone", () => {
    const display = render("$$\na \\\\\nb\n$$");
    expect(display).toContain("md-math");
    expect(display).toContain("katex");
    expect(display.split("md-math")[0]).not.toContain("<br");
    // Inline `$…$` pairs must close on the same line (parse.ts escapes a lone `$` as a price), so the break here
    // sits after the formula, outside the KaTeX markup.
    const inline = render("x $a+b$ y\nnext");
    expect(inline).toContain("katex");
    expect(count(inline, "<br")).toBe(1);
    expect(inline.lastIndexOf("katex")).toBeLessThan(inline.indexOf("<br"));
  });

  it("adds no breaks to tables", () => {
    const html = render("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(html).toContain("<table");
    expect(html).not.toContain("<br");
  });

  it("drops the callout marker and its break, keeps the break between body lines", () => {
    const html = render("> [!NOTE]\n> line1\n> line2");
    expect(html).toContain('data-kind="note"');
    expect(html).not.toContain("[!NOTE]");
    expect(count(html, "<br")).toBe(1);
  });

  it("breaks lines while streaming and keeps the caret", () => {
    const html = render("1\n2\n3", true);
    expect(count(html, "<br")).toBe(2);
    expect(html).toContain("md-caret");
  });
});

describe("QA-146 task list checkboxes", () => {
  beforeAll(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
  it("names each checkbox with its item text", () => {
    const html = render("- [ ] task one\n- [x] task two");
    expect(html).toMatch(/role="checkbox"[^>]*aria-label="task one"|aria-label="task one"[^>]*role="checkbox"/);
    expect(html).toMatch(/aria-label="task two"/);
  });
});

describe("chat surface renderers", () => {
  beforeAll(async () => { vi.spyOn(console, "error").mockImplementation(() => {}); await loadHeavy(); });

  it("shows a file-path title and highlights meta lines", () => {
    const html = render('```ts title="src/a.ts" {2}\nconst a = 1;\nconst b = 2;\n```');
    expect(html).toContain("md-code-file");
    expect(html).toContain("src/a.ts");
    expect(html).toContain("md-l-hl");
  });

  it("marks diff lines as added, removed and hunk", () => {
    const html = render("```diff\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n```");
    expect(html).toContain('data-diff="true"');
    expect(count(html, "md-l-add")).toBe(1);
    expect(count(html, "md-l-del")).toBe(1);
    expect(count(html, "md-l-hunk")).toBe(1);
  });

  it("folds a callout with a title (details element), closed by - and open by +", () => {
    const closed = render("> [!NOTE]- Long logs\n> line one\n> line two");
    expect(closed).toContain("<details");
    expect(closed).not.toContain(" open");
    expect(closed).toContain("Long logs");
    expect(render("> [!TIP]+ Faster\n> do this")).toMatch(/<details[^>]* open/);
    expect(render("> [!DETAILS] More\n> body")).toContain("<details");
  });

  it("keeps a marker-line-only callout text as the body", () => {
    const html = render("> [!WARNING] Be careful");
    expect(html).toContain("Be careful");
    expect(html).not.toContain("<details");
  });

  it("wraps a table with tools, and a streaming tail table gets none", () => {
    const md = "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |";
    expect(render(md)).toContain("md-table-tools");
    expect(render(md, true)).not.toContain("md-table-tools");
  });

  it("shows a skeleton while a mermaid fence is still open", () => {
    const html = render("```mermaid\nflowchart TD\n A-->B", true);
    expect(html).not.toContain("flowchart");
  });
});

describe("math forms models write", () => {
  beforeAll(async () => { vi.spyOn(console, "error").mockImplementation(() => {}); await loadHeavy(); });
  const forms: Array<[string, string]> = [
    ["inline dollars", "The roots are $x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$ here."],
    ["inline parens", "The roots are \\(x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}\\) here."],
    ["display brackets", "Solve:\n\n\\[\n\\int x e^x\\,dx = (x-1)e^x + C\n\\]\n"],
    ["display dollars block", "Solve:\n\n$$\n\\int x e^x\\,dx = (x-1)e^x + C\n$$\n"],
    ["display dollars one line", "$$\\int_0^1 x^2 dx = \\tfrac13$$"],
    ["align env", "$$\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}$$"],
    ["single letter", "Let $n$ be an integer."],
    ["math in bold list", "- **Result:** $E = mc^2$\n- **Next:** \\(a^2+b^2=c^2\\)"],
  ];
  for (const [name, md] of forms) it(`typesets ${name}`, () => {
    const html = render(md);
    expect(html).toContain("katex");
    expect(html).toContain("katex-html");
    expect(html).not.toContain("katex-error");
    expect(html.replace(/<annotation[\s\S]*?<\/annotation>/g, "")).not.toMatch(/\\frac|\\int|\\\(|\\\[/);
  });
  it("leaves prices alone", () => {
    const html = render("It costs $5 or $10 a month.");
    expect(html).not.toContain("katex");
    expect(html).toContain("$5 or $10");
  });
});

describe("punctuation after an inline formula", () => {
  beforeAll(async () => { await loadHeavy(); });
  it("gets a word joiner so it cannot wrap alone", () => {
    expect(render("so $x^2$.")).toContain("⁠.");
    expect(render("so $x^2$ and more")).not.toContain("⁠");
  });
});
