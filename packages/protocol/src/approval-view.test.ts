import { describe, expect, it } from "vitest";
import { approvalView, humanizeValue } from "./approval-view.ts";

const plain = (s: string) => expect(s).not.toMatch(/[{}]|object Object/);

describe("humanizeValue", () => {
  it("array of people", () => {
    const s = humanizeValue([{ name: "Dana", email: "d@x.com" }, { email: "l@y.com" }]);
    expect(s).toBe("Dana <d@x.com>, l@y.com"); plain(s);
  });
  it("object without known fields becomes key: value pairs, nested dropped", () => {
    const s = humanizeValue({ a: 1, b: "two", c: { d: 1 }, e: true, f: "x" });
    expect(s).toBe("a: 1, b: two, e: Yes"); plain(s);
  });
  it("null, empty, scalars", () => {
    expect(humanizeValue(null)).toBe(""); expect(humanizeValue("  ")).toBe(""); expect(humanizeValue(false)).toBe("No"); expect(humanizeValue(5)).toBe("5");
  });
  it("cuts long strings and long arrays", () => {
    expect(humanizeValue("x".repeat(300)).length).toBe(158);
    expect(humanizeValue(["a", "b", "c", "d", "e", "f"])).toBe("a, b, c, +3 more");
    expect(humanizeValue(["a", "b", "c", "d", "e", "f"], { more: (n) => `${n} autres` })).toBe("a, b, c, 3 autres");
  });
  it("deep nesting is dropped, never printed", () => {
    plain(humanizeValue({ a: { b: { c: { d: { e: 1 } } } } }));
    expect(humanizeValue([[[[["x"]]]]])).toBe("");
  });
});

describe("approvalView", () => {
  it("picks the target in several spellings", () => {
    expect(approvalView({ argsPreview: { to: "dana@x.com", subject: "Hi" } }).target).toBe("dana@x.com");
    expect(approvalView({ argsPreview: { Recipient: [{ name: "Dana" }] } }).target).toBe("Dana");
    expect(approvalView({ argsPreview: { customer_name: "Acme", company: "Acme Inc" } }).target).toBe("Acme Inc");
    expect(approvalView({ argsPreview: { subject: "Hi" } }).target).toBeNull();
  });
  it("labels, skips internal keys and caps", () => {
    const v = approvalView({ argsPreview: { sendAt: "now", _trace: "t", idempotencyKey: "k", executionId: "e", a: 1, b: 2, c: 3 } }, 3);
    expect(v.rows.map((r) => r.label)).toEqual(["Send at", "A", "B"]);
    expect(v.hidden).toBe(1);
  });
  it("handles missing preview", () => {
    expect(approvalView({ argsPreview: null })).toEqual({ target: null, rows: [], hidden: 0 });
  });
});
