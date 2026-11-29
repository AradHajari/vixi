import { describe, expect, it, vi } from "vitest";
import { DRAFT_PREFIX, readDraft, writeDraft } from "../../../lib/drafts";
import type { KV } from "../../../lib/outbox";
import { DraftStore, type DraftDeps } from "./draft-store";

const mem = (): KV & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

/** A client whose uploads resolve when the test says so. */
function fakeClient() {
  const pending: Array<{ name: string; sessionId?: string; signal?: AbortSignal; resolve: (id: string) => void; reject: (e: unknown) => void }> = [];
  const client = {
    uploadFile: vi.fn((src: { name: string; size: number; mime?: string }, o: { sessionId?: string; signal?: AbortSignal } = {}) =>
      new Promise((resolve, reject) => {
        pending.push({ name: src.name, sessionId: o.sessionId, signal: o.signal, reject, resolve: (id) => resolve({ id, name: src.name, mime: src.mime ?? "", size: src.size }) });
      })),
    fetchFile: vi.fn(async () => { throw Object.assign(new Error("no thumb"), { code: "no_thumbnail" }); }),
  } as unknown as DraftDeps["client"];
  return { client, pending };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const file = (name: string, type = "application/pdf") => new File(["data"], name, { type });

function setup(kv = mem()) {
  const { client, pending } = fakeClient();
  const store = new DraftStore(() => kv);
  store.deps = { client, toast: vi.fn(), t: (k: string) => k };
  return { store, kv, pending, client };
}

describe("draft store", () => {
  it("an upload started for chat A finishes into A after switching to B; B is untouched", async () => {
    const { store, kv, pending } = setup();
    store.add("u:A", [file("a.pdf")]);
    store.setText("u:B", "hello B");
    expect(pending[0]!.sessionId).toBe("A");
    pending[0]!.resolve("f1");
    await flush();
    expect(store.get("u:A").items).toMatchObject([{ name: "a.pdf", status: "done", id: "f1" }]);
    expect(store.get("u:B")).toMatchObject({ text: "hello B", items: [] });
    expect(readDraft(kv, "u:A").files).toEqual([{ id: "f1", name: "a.pdf", mime: "application/pdf", size: 4 }]);
  });

  it("a done file is persisted and a new store hydrates it as done", async () => {
    const { store, kv, pending } = setup();
    store.add("u:new", [file("b.pdf")]);
    store.setText("u:new", "what is this?");
    pending[0]!.resolve("f2");
    await flush();
    store.flush();
    const again = setup(kv).store;
    const e = again.get("u:new");
    expect(e.text).toBe("what is this?");
    expect(e.items).toMatchObject([{ id: "f2", name: "b.pdf", status: "done", progress: 1 }]);
    expect(e.items[0]!.file).toBeUndefined();
  });

  it("only keeps the in-memory draft of the key you look at (switching shows each chat's own draft)", () => {
    const { store } = setup();
    store.setText("u:new", "new chat text");
    expect(store.get("u:A").text).toBe("");
    expect(store.get("u:new").text).toBe("new chat text");
  });

  it("rebindDraft moves text and items, and an in-flight upload resolves into the new key", async () => {
    const { store, kv, pending } = setup();
    store.add("u:new", [file("c.pdf")]);
    store.setText("u:new", "follow-up");
    store.rebind("u:new", "u:s1");
    expect(store.get("u:new")).toMatchObject({ text: "", items: [] });
    expect(store.get("u:s1").text).toBe("follow-up");
    pending[0]!.resolve("f3");
    await flush();
    expect(store.get("u:s1").items).toMatchObject([{ id: "f3", status: "done" }]);
    expect(store.get("u:new").items).toEqual([]);
    expect(readDraft(kv, "u:s1")).toMatchObject({ text: "follow-up", files: [{ id: "f3" }] });
    expect(kv.m.has(DRAFT_PREFIX + "u:new")).toBe(false);
  });

  it("clear empties the draft and removes the stored copy", async () => {
    const { store, kv, pending } = setup();
    store.add("u:A", [file("d.pdf")]);
    store.setText("u:A", "send me");
    pending[0]!.resolve("f4");
    await flush();
    store.flush();
    expect(kv.m.has(DRAFT_PREFIX + "u:A")).toBe(true);
    store.clear("u:A");
    expect(store.get("u:A")).toMatchObject({ text: "", items: [] });
    expect(kv.m.has(DRAFT_PREFIX + "u:A")).toBe(false);
  });

  it("text is persisted after the debounce", async () => {
    vi.useFakeTimers();
    try {
      const { store, kv } = setup();
      store.setText("u:A", "typing");
      expect(kv.m.has(DRAFT_PREFIX + "u:A")).toBe(false);
      vi.advanceTimersByTime(350);
      expect(readDraft(kv, "u:A").text).toBe("typing");
    } finally { vi.useRealTimers(); }
  });

  it("remove drops the file from the stored draft", async () => {
    const { store, kv, pending } = setup();
    store.add("u:A", [file("e.pdf")]);
    pending[0]!.resolve("f5");
    await flush();
    store.remove(store.get("u:A").items[0]!.key);
    expect(kv.m.has(DRAFT_PREFIX + "u:A")).toBe(false);
  });

  it("resetDraftStore aborts running uploads and forgets every draft", () => {
    const kv = mem();
    writeDraft(kv, "u:B", { text: "stored", files: [] });
    const { store, pending } = setup(kv);
    store.add("u:A", [file("f.pdf")]);
    store.get("u:B");
    store.reset();
    expect(pending[0]!.signal?.aborted).toBe(true);
    expect(store.get("u:A").items).toEqual([]);
  });
});
