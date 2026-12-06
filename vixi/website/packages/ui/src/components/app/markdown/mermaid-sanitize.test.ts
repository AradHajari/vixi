import { describe, expect, it } from "vitest";
import { cleanMermaid, sanitizeSvgMarkup } from "./mermaid-block";

describe("mermaid-block hardening", () => {
  it("strips %%{init}%% directives so model output cannot override securityLevel", () => {
    const out = cleanMermaid('%%{init: {"securityLevel": "loose"}}%%\ngraph TD\n  A-->B');
    expect(out).toBe("graph TD\n  A-->B");
  });

  it("strips script, foreignObject, iframe, event handlers, and javascript: URIs from rendered SVG", () => {
    const dirty = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
      '<script>alert(1)</script>',
      '<foreignObject><body onload="alert(2)">hi</body></foreignObject>',
      '<a href="javascript:alert(3)" xlink:href="javascript:alert(4)" onclick="alert(5)"><rect width="10" height="10" onmouseover="alert(6)"/></a>',
      '<g><text>safe</text></g>',
      "</svg>",
    ].join("");
    const safe = sanitizeSvgMarkup(dirty);
    expect(safe).not.toMatch(/<script/i);
    expect(safe).not.toMatch(/<foreignObject/i);
    expect(safe).not.toMatch(/\bonclick=/i);
    expect(safe).not.toMatch(/\bonmouseover=/i);
    expect(safe).not.toMatch(/javascript:/i);
    expect(safe).toContain("safe");
  });
});
