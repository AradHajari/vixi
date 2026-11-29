import { describe, expect, it } from "vitest";
import { clearAccountStorage, countFor, enqueue, requeue, sessionKey, MAX_QUEUED, nextFor, readOutbox, remove, type KV } from "./outbox";
import { readDraft, writeDraft } from "./drafts";

const mem = (): KV & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

describe("blocked storage", () => {
  it("never throws", () => {
    const bad: KV = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
    expect(enqueue(bad, { id: "1", sessionKey: "a", text: "x" })).toBe(true);
    expect(readOutbox(bad)).toEqual([]);
  });
});

describe("outbox", () => {
  it("is first-in first-out per chat and removable", () => {
    const kv = mem();
    enqueue(kv, { id: "1", sessionKey: "a", text: " one ", at: 1 });
    enqueue(kv, { id: "2", sessionKey: "b", text: "two", at: 2 });
    enqueue(kv, { id: "3", sessionKey: "a", text: "three", at: 3 });
    expect(nextFor(kv, "a")?.text).toBe("one");
    expect(countFor(kv, "a")).toBe(2);
    remove(kv, "1");
    expect(nextFor(kv, "a")?.id).toBe("3");
    remove(kv, "3"); remove(kv, "2");
    expect(kv.m.size).toBe(0);
  });
  it("refuses empty text and a full box", () => {
    const kv = mem();
    expect(enqueue(kv, { id: "x", sessionKey: "a", text: "  " })).toBe(false);
    for (let i = 0; i < MAX_QUEUED; i++) expect(enqueue(kv, { id: String(i), sessionKey: "a", text: "m" })).toBe(true);
    expect(enqueue(kv, { id: "over", sessionKey: "a", text: "m" })).toBe(false);
  });
  it("ignores junk in storage", () => {
    const kv = mem();
    kv.setItem("tavix:outbox", '[{"id":1},"x",null]');
    expect(readOutbox(kv)).toEqual([]);
  });
});

describe("per account storage", () => {
  const store = () => {
    const m = new Map<string, string>();
    return { m, get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, removeItem: (k: string) => void m.delete(k), setItem: (k: string, v: string) => void m.set(k, v), getItem: (k: string) => m.get(k) ?? null };
  };
  it("keys include the account, so account B never sees or sends A's draft or queued message", () => {
    const kv = store();
    const a = sessionKey("user-a", null), b = sessionKey("user-b", null);
    expect(a).not.toBe(b);
    writeDraft(kv, a, { text: "A's secret draft", files: [] });
    enqueue(kv, { id: "1", sessionKey: a, text: "A's queued message" });
    expect(readDraft(kv, b).text).toBe("");
    expect(nextFor(kv, b)).toBeNull();
    expect(countFor(kv, b)).toBe(0);
    expect(readDraft(kv, a).text).toBe("A's secret draft");
  });
  it("sign-out removes drafts, the outbox, notes and workspace panels, but not UI preferences", () => {
    const kv = store();
    writeDraft(kv, sessionKey("u", "s1"), { text: "draft", files: [{ id: "f1", name: "a.pdf", mime: "application/pdf", size: 3 }] });
    enqueue(kv, { id: "1", sessionKey: sessionKey("u", "s1"), text: "queued" });
    kv.setItem("tavix:notes:u:chat", "n"); kv.setItem("tavix:workspace:u", "w"); kv.setItem("tavix:edu-chat:s1", "{}"); kv.setItem("tavix:work:has-org:u", "1");
    kv.setItem("vixi:starters:u:en", "[\"Plan my trip to Lisbon\"]"); kv.setItem("vixi:workspaces:u", "[{\"name\":\"Taxes\"}]");
    kv.setItem("tavix:chats:collapsed", "1"); kv.setItem("vixi:onboarding-seen:u", "1");
    expect(clearAccountStorage(kv)).toBe(8);
    expect([...kv.m.keys()].sort()).toEqual(["tavix:chats:collapsed", "vixi:onboarding-seen:u"]);
  });
});

describe("requeue (QA-028)", () => {
  it("puts a message that found the instance waking back first in its own chat's line", () => {
    const kv = mem();
    enqueue(kv, { id: "1", sessionKey: "a", text: "one", at: 1 });
    enqueue(kv, { id: "2", sessionKey: "b", text: "two", at: 2 });
    requeue(kv, { id: "0", sessionKey: "a", text: "zero", at: 0 });
    expect(nextFor(kv, "a")?.id).toBe("0");
    expect(countFor(kv, "a")).toBe(2);
    expect(requeue(kv, { id: "9", sessionKey: "c", text: "solo" })).toBe(true);
    expect(nextFor(kv, "c")?.id).toBe("9");
  });
});
