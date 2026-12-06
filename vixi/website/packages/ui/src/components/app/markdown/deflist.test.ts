import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "../markdown";

const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("definition lists", () => {
  it("renders term and definitions as dl/dt/dd", () => {
    const html = render("Apple\n: A **fruit**\n: Also a company\nPear\n: Another fruit");
    expect(html).toContain("<dl");
    expect(html.match(/<dt/g)).toHaveLength(2);
    expect(html.match(/<dd/g)).toHaveLength(3);
    expect(html).toContain("<strong>fruit</strong>");
  });
  it("leaves ordinary paragraphs alone", () => {
    expect(render("a: b\nc")).not.toContain("<dl");
  });
});
