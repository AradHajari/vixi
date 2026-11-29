import { describe, expect, it } from "vitest";
import { hasPrefill, setPrefill, takePrefill } from "./composerPrefill";

describe("composer prefill", () => {
  it("hands text and files back once, per chat", () => {
    setPrefill("s1", { text: "hello", files: [] });
    expect(hasPrefill("s1")).toBe(true);
    expect(hasPrefill("s2")).toBe(false);
    expect(takePrefill("s1")).toEqual({ text: "hello", files: [] });
    expect(takePrefill("s1")).toBeNull();
  });
  it("keeps two edits in order and uses 'new' for the new-chat screen", () => {
    setPrefill(null, { text: "a", files: [] });
    setPrefill(null, { text: "b", files: [] });
    expect(takePrefill(null)?.text).toBe("a\nb");
  });
});
