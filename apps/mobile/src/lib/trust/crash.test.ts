import { describe, expect, it } from "vitest";
import { crashNote } from "./crash";

describe("crashNote", () => {
  it("leads with the boundary and message, then stack and component stack", () => {
    const e = new Error("Rendered more hooks than during the previous render.");
    e.stack = "Error: Rendered more hooks than during the previous render.\n    at useRef (index.bundle?platform=ios&token=abc:1:2)\n    at Pair (pair.tsx:30:3)";
    const n = crashNote("computers/pair", e, "\n    in Pair\n    in Stack");
    expect(n.split("\n")[0]).toBe("Screen crashed (computers/pair): Rendered more hooks than during the previous render.");
    expect(n).toContain("Stack:\nat useRef (index.bundle:1:2)");
    expect(n).not.toContain("token=abc");
    expect(n).toContain("Component stack:\nin Pair\nin Stack");
  });

  it("fits the server's note limit by dropping frames from the end", () => {
    const e = new Error("x");
    e.stack = Array.from({ length: 14 }, (_, i) => `at f${i} (${"a".repeat(300)}.js:1:1)`).join("\n");
    const n = crashNote("s", e, "", 1000);
    expect(n.length).toBeLessThanOrEqual(1000);
    expect(n.startsWith("Screen crashed (s): x")).toBe(true);
  });
});
