import { describe, expect, it } from "vitest";
import { DRAFT_PREFIX, DRAFT_TTL_MS, moveDraft, readDraft, writeDraft } from "./drafts";
import { sessionKey, type KV } from "./outbox";

const mem = (): KV & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
const f1 = { id: "f1", name: "a.png", mime: "image/png", size: 10 };
const f2 = { id: "f2", name: "b.pdf", mime: "application/pdf", size: 20 };

describe("drafts", () => {
  it("reads a legacy plain-string draft as text with no files", () => {
    const kv = mem();
    kv.setItem(DRAFT_PREFIX + "u:s1", "hello there");
    expect(readDraft(kv, "u:s1", 5)).toEqual({ text: "hello there", files: [], at: 5 });
    kv.setItem(DRAFT_PREFIX + "u:s2", "42"); // valid JSON but not a draft object
    expect(readDraft(kv, "u:s2").text).toBe("42");
  });

  it("round-trips text and files per chat", () => {
    const kv = mem();
    writeDraft(kv, "a", { text: "hi", files: [f1, f2], at: 100 });
    writeDraft(kv, "b", { text: "other", files: [], at: 100 });
    expect(readDraft(kv, "a", 200)).toEqual({ text: "hi", files: [f1, f2], at: 100 });
    expect(readDraft(kv, "b", 200).text).toBe("other");
    writeDraft(kv, "c", { text: "", files: [f1] });
    expect(readDraft(kv, "c").files).toEqual([f1]);
  });

  it("an empty draft removes the key", () => {
    const kv = mem();
    writeDraft(kv, "a", { text: "hi", files: [] });
    writeDraft(kv, "a", { text: "   ", files: [] });
    expect(kv.m.size).toBe(0);
    expect(readDraft(kv, "a").text).toBe("");
  });

  it("filters malformed files and ignores broken values", () => {
    const kv = mem();
    kv.setItem(DRAFT_PREFIX + "a", JSON.stringify({ v: 1, text: "x", at: 1, files: [f1, null, { id: 3 }, { id: "", name: "n", mime: "m", size: 1 }, { ...f2, extra: true }] }));
    expect(readDraft(kv, "a", 2).files).toEqual([f1, f2]);
    kv.setItem(DRAFT_PREFIX + "b", JSON.stringify({ v: 1, text: 7, files: "nope" }));
    expect(readDraft(kv, "b")).toMatchObject({ text: "", files: [] });
  });

  it("expires after 30 days", () => {
    const kv = mem();
    writeDraft(kv, "a", { text: "old", files: [f1], at: 0 });
    expect(readDraft(kv, "a", DRAFT_TTL_MS - 1).text).toBe("old");
    expect(readDraft(kv, "a", DRAFT_TTL_MS + 1)).toMatchObject({ text: "", files: [] });
    expect(kv.m.size).toBe(0);
  });

  it("moveDraft moves into an empty target and keeps a non-empty one", () => {
    const kv = mem();
    writeDraft(kv, "new", { text: "follow-up", files: [f1] });
    moveDraft(kv, "new", "s1");
    expect(readDraft(kv, "s1")).toMatchObject({ text: "follow-up", files: [f1] });
    expect(kv.m.has(DRAFT_PREFIX + "new")).toBe(false);

    writeDraft(kv, "new", { text: "mine", files: [] });
    moveDraft(kv, "new", "s1");
    expect(readDraft(kv, "s1").text).toBe("follow-up");
    expect(kv.m.has(DRAFT_PREFIX + "new")).toBe(false);
  });

  it("is per account: keys include the user id", () => {
    const kv = mem();
    writeDraft(kv, sessionKey("user-a", null), { text: "A's draft", files: [f1] });
    expect(readDraft(kv, sessionKey("user-b", null))).toMatchObject({ text: "", files: [] });
    expect(readDraft(kv, sessionKey("user-a", null)).text).toBe("A's draft");
  });

  it("survives blocked storage", () => {
    const bad: KV = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
    expect(readDraft(bad, "a").text).toBe("");
    expect(() => writeDraft(bad, "a", { text: "x", files: [] })).not.toThrow();
    expect(() => moveDraft(bad, "a", "b")).not.toThrow();
  });
});
