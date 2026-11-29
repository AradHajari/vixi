import { describe, expect, it } from "vitest";
import { findEduLinks, findFences, findGraphBlocks, findVisualBlocks, isTavixHref, parseGraphSpec, parseVisual, splitGraphBlocks, stripFnLhs, stripPolarLhs } from "./blocks.ts";

const ID = "3f2b8c1e-1d2a-4b7c-9e0f-0123456789ab";
const spec = JSON.stringify({ version: 1, items: [{ kind: "fn", expr: "a sin(b x)" }], sliders: [{ name: "a", min: 0, max: 5, value: 1 }, { name: "b", min: 0, max: 5, value: 2 }] });

describe("fences", () => {
  it("finds complete and streaming graph blocks", () => {
    const md = `Here:\n\n\`\`\`graph\n${spec}\n\`\`\`\n\nAnd code:\n~~~python\nprint(1)\n~~~\n\n\`\`\`graph\n{"items": [`;
    const all = findFences(md);
    expect(all.map((b) => [b.lang, b.complete])).toEqual([["graph", true], ["python", true], ["graph", false]]);
    const g = findGraphBlocks(md);
    expect(g).toHaveLength(2);
    expect(g[0]!.body).toBe(spec);
    expect(md.slice(g[0]!.start, g[0]!.end)).toBe(`\`\`\`graph\n${spec}\n\`\`\`\n`);
    expect(g[1]!.body).toBe('{"items": [');
    expect(g[1]!.end).toBe(md.length);
  });
  it("needs a closing fence at least as long as the opening one", () => {
    const md = "````graph\n{}\n```\n````";
    const [b] = findFences(md);
    expect(b!.complete).toBe(true);
    expect(b!.body).toBe("{}\n```");
  });
  it("ignores fences indented 4+ spaces and handles empty input", () => {
    expect(findFences("    ```graph\n{}\n    ```")).toEqual([]);
    expect(findFences("")).toEqual([]);
    expect(findFences("```GRAPH extra\n{}\n```")[0]!.lang).toBe("graph");
  });
});

describe("parseGraphSpec", () => {
  it("accepts a valid spec and fills defaults", () => {
    const r = parseGraphSpec(spec);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.spec.version).toBe(1); expect(r.warnings).toEqual([]); }
  });
  it("tolerates trailing commas", () => {
    expect(parseGraphSpec('{"items":[{"kind":"fn","expr":"x^2",},],}').ok).toBe(true);
  });
  it.each([
    ['{"items": [', /^The graph data is not valid JSON/],
    ["{\n  \"items\": [1 2]}\n", /not valid JSON \(line 2, column 15\)/],
    ['{"items": []}', /^items: Too small: expected array to have >=1 items/],
    ['{"items": [{"kind": "circle"}]}', /^items\[0\]: unknown kind \(use fn, param/],
    ['{"items": [{"kind": "fn"}]}', /^items\[0\].expr: Invalid input: expected/],
    ['{"items": [{"kind": "fn", "expr": "x +"}]}', /^items\[0\]\.expr: Expression ends too early/],
    ['{"items": [{"kind": "fn", "expr": "q x"}]}', /^items\[0\]\.expr: Unknown variable "q" \(use x\)/],
    ['{"items": [{"kind": "ineq", "expr": "x +", "op": "<"}]}', /^items\[0\]\.expr:/],
    ['{"items": [{"kind": "param", "x": "cos(t)", "y": "sin(", "t": [0, 6]}]}', /^items\[0\]\.y:/],
    ['{"items": [{"kind": "polar", "r": "1 + cos(phi)"}]}', /^items\[0\]\.r: Unknown variable "phi"/],
    ['{"items": [{"kind": "point", "x": "a", "y": 1}]}', /^items\[0\]\.x: Unknown variable "a"/],
    ['{"items": [{"kind": "point", "x": 1, "y": "b"}]}', /^items\[0\]\.y: Unknown variable "b"/],
    ['{"items": [{"kind": "vline", "x": 1}], "sliders": [{"name": "a", "min": 2, "max": 1, "value": 1}]}', /^slider a: min must be less than max/],
    ['{"x": [5, 1], "items": [{"kind": "vline", "x": 1}]}', /^x: the range must go from low to high/],
    ['{"y": [0, 0], "items": [{"kind": "vline", "x": 1}]}', /^y: the range/],
    ["[]", /^graph: Invalid input: expected object/],
  ])("rejects %s", (body, re) => {
    const r = parseGraphSpec(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(re);
  });
  it("accepts every item kind and warns about out-of-range slider values", () => {
    const r = parseGraphSpec(JSON.stringify({
      items: [
        { kind: "fn", expr: "y = k x" }, { kind: "param", x: "cos(t)", y: "k sin(t)", t: [0, 6.3] }, { kind: "polar", r: "r = k cos(3theta)" },
        { kind: "point", x: "k", y: "2k", label: "P" }, { kind: "point", x: 1, y: 2 }, { kind: "segment", from: [0, 0], to: [1, 1] },
        { kind: "vector", from: [0, 0], to: [1, 2] }, { kind: "ineq", expr: "x^2", op: ">=" }, { kind: "vline", x: 2 },
      ],
      sliders: [{ name: "k", min: 0, max: 1, value: 3 }],
    }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.warnings).toEqual(["slider k: value is outside min..max."]);
  });
  it("explains non-SyntaxError JSON failures generically", () => {
    expect(parseGraphSpec("")).toEqual({ ok: false, error: "The graph data is not valid JSON." });
  });
  it("strips y= and r= prefixes", () => {
    expect(stripFnLhs("y = x^2")).toBe("x^2");
    expect(stripFnLhs("f(x)=x")).toBe("x");
    expect(stripFnLhs("x^2")).toBe("x^2");
    expect(stripPolarLhs("r(theta) = 2")).toBe("2");
    expect(stripPolarLhs("r=1")).toBe("1");
  });
});

describe("splitGraphBlocks", () => {
  it("splits text and graphs, parsing only complete blocks", () => {
    const md = `Before\n\`\`\`graph\n${spec}\n\`\`\`\nAfter\n\`\`\`graph\n{`;
    const parts = splitGraphBlocks(md);
    expect(parts.map((p) => p.type)).toEqual(["text", "graph", "text", "graph"]);
    expect(parts[0]).toEqual({ type: "text", text: "Before\n" });
    expect(parts[1]).toMatchObject({ type: "graph", complete: true, parsed: { ok: true } });
    expect(parts[2]).toEqual({ type: "text", text: "After\n" });
    expect(parts[1]).toMatchObject({ lang: "graph", parsed: { kind: "graph" } });
    expect(parts[3]).toEqual({ type: "graph", lang: "graph", body: "{", complete: false, parsed: null });
    expect(splitGraphBlocks("just text")).toEqual([{ type: "text", text: "just text" }]);
    expect(splitGraphBlocks(`\`\`\`graph\n${spec}\n\`\`\``)).toHaveLength(1);
  });
});

describe("edu links", () => {
  it("finds known tavix links and skips unknown ones", () => {
    const md = `Your deck: [Photosynthesis deck](tavix-deck:${ID}) and [quiz](tavix-quiz:${ID}). [x](tavix-video:${ID}) [y](https://x.test) [bad](tavix-quiz:nope)`;
    const links = findEduLinks(md);
    expect(links.map((l) => [l.label, l.kind, l.id])).toEqual([["Photosynthesis deck", "deck", ID], ["quiz", "quiz", ID]]);
    expect(links[0]!.href).toBe(`tavix-deck:${ID}`);
    expect(md.slice(links[0]!.index).startsWith("[Photosynthesis deck]")).toBe(true);
    expect(isTavixHref(`tavix-video:${ID}`)).toBe(true);
    expect(isTavixHref("https://tavix.dev")).toBe(false);
  });
});

describe("charts in fences", () => {
  const b6 = '{"type":"bar","title":"City Populations","items":[{"label":"Toronto","value":2794356},{"label":"Montreal","value":1762949}]}';
  it("finds ```chart fences", () => {
    const md = `\`\`\`chart\n${b6}\n\`\`\`\n\`\`\`python\nx\n\`\`\``;
    expect(findVisualBlocks(md).map((b) => b.lang)).toEqual(["chart"]);
    expect(splitGraphBlocks(md)[0]).toMatchObject({ type: "graph", lang: "chart", parsed: { ok: true, kind: "chart" } });
  });
  it("draws chart data in a ```graph fence as a chart", () => {
    expect(parseVisual("graph", b6)).toMatchObject({ ok: true, kind: "chart", spec: { labels: ["Toronto", "Montreal"] } });
    expect(parseVisual("graph", '{"graph":{"items":[{"label":"Toronto","value":1}]}}')).toMatchObject({ ok: true, kind: "chart" });
  });
  it("keeps math graphs on the graph path", () => {
    expect(parseVisual("graph", '{"items":[{"kind":"fn","expr":"sin(x)"}]}')).toMatchObject({ ok: true, kind: "graph" });
    expect(parseVisual("graph", '{"items": [{"kind": "circle"}]}')).toEqual({ ok: false, kind: "graph", error: "items[0]: unknown kind (use fn, param, polar, point, segment, vector, ineq or vline)." });
    expect(parseVisual("chart", '{"items": [{"kind": "fn", "expr": "x"}]}')).toEqual({ ok: false, kind: "chart", error: "This chart needs labels and series (or rows of label and value)." });
  });
  it("a ```graph fence that is neither keeps the graph error unless it says chart", () => {
    // Math items that forgot `kind` look like rows, but the useful message is the graph one.
    const noKind = parseVisual("graph", '{"items":[{"expr":"sin(x)"}]}');
    expect(noKind.ok).toBe(false);
    expect(!noKind.ok && noKind.error).toMatch(/^items\[0\]: unknown kind/);
    const typeFn = parseVisual("graph", '{"items":[{"type":"fn","expr":"sin(x)"}]}');
    expect(!typeFn.ok && typeFn.error).toMatch(/^items\[0\]: unknown kind/);
    // A chart that can't be drawn keeps the chart error.
    const pie = parseVisual("graph", '{"type":"pie","items":[{"label":"a","value":-1}]}');
    expect(!pie.ok && pie.error).toMatch(/pie values must not be negative/);
  });
});
