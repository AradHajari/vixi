import { HermesApiError } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { backoffMs, isNetworkError } from "./network";
import {
  alreadyDelivered, blockedBy, claim, complete, draftKey, enqueue, forSession, getDraft, getDraftFiles, MAX_QUEUED, newEntry, nextDue, parseDrafts, parseQueue,
  recover, release, retryNow, setDraft, wake, DRAFT_MAX_CHARS, type OutboxEntry,
} from "./outbox";

const e = (id: string, o: Partial<{ sessionId: string | null; text: string; now: number }> = {}) =>
  newEntry({ id, sessionId: o.sessionId === undefined ? "s1" : o.sessionId, text: o.text ?? `msg ${id}`, now: o.now ?? 1000 });

describe("isNetworkError", () => {
  it("recognizes fetch failures and not server answers", () => {
    expect(isNetworkError(new TypeError("Network request failed"))).toBe(true);
    expect(isNetworkError(new Error("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new Error("The Internet connection appears to be offline."))).toBe(true);
    expect(isNetworkError(new HermesApiError(500, "boom", "x"))).toBe(false);
    expect(isNetworkError(new HermesApiError(0, "network", "Network request failed"))).toBe(false);
    const abort = new Error("aborted"); abort.name = "AbortError";
    expect(isNetworkError(abort)).toBe(false);
    expect(isNetworkError(new Error("Something else"))).toBe(false);
  });
  it("backs off 2s, 4s, 8s up to 60s, with up to 20% jitter", () => {
    expect([1, 2, 3, 4, 10].map((n) => backoffMs(n))).toEqual([2000, 4000, 8000, 16000, 60000]);
    expect(backoffMs(1, 0.5)).toBe(2200);
    expect(backoffMs(0)).toBe(2000);
  });
});

describe("outbox queue", () => {
  it("enqueue is idempotent by id and capped", () => {
    let q: OutboxEntry[] = [];
    q = enqueue(q, e("a"));
    expect(enqueue(q, e("a"))).toBe(q);
    for (let i = 0; i < MAX_QUEUED + 5; i++) q = enqueue(q, e(`m${i}`, { now: 2000 + i }));
    expect(q).toHaveLength(MAX_QUEUED);
    expect(q[q.length - 1]!.id).toBe(`m${MAX_QUEUED + 4}`);
  });

  it("sends oldest first, one at a time per chat", () => {
    let q = enqueue(enqueue(enqueue([], e("b", { now: 2000 })), e("a", { now: 1000 })), e("x", { sessionId: "s2", now: 1500 }));
    expect(forSession(q, "s1").map((x) => x.id)).toEqual(["a", "b"]);
    expect(nextDue(q, "s1", 5000)?.id).toBe("a");
    expect(claim(q, "b", 5000)).toBe(q); // not first: cannot jump the line
    q = claim(q, "a", 5000);
    expect(q.find((x) => x.id === "a")).toMatchObject({ state: "sending", attempts: 1 });
    expect(claim(q, "a", 5000)).toBe(q); // already in flight: no double send
    expect(nextDue(q, "s1", 5000)).toBeNull(); // b waits for a
    expect(nextDue(q, "s2", 5000)?.id).toBe("x"); // other chats are independent
  });

  it("no signal keeps the message with backoff; success removes it", () => {
    let q = claim(enqueue([], e("a")), "a", 1000);
    q = release(q, "a", { network: true, error: "offline", now: 1000, maybeDelivered: true });
    expect(q[0]).toMatchObject({ state: "queued", nextAt: 3000, maybeDelivered: true, attempts: 1 });
    expect(nextDue(q, "s1", 2000)).toBeNull();
    expect(nextDue(q, "s1", 3000)?.id).toBe("a");
    q = claim(q, "a", 3000);
    q = release(q, "a", { network: true, now: 3000 });
    expect(q[0]!.nextAt).toBe(3000 + 4000); // attempts 2
    expect(wake(q, 3500)[0]!.nextAt).toBe(3500); // back online: try now
    expect(complete(q, "a")).toEqual([]);
  });

  it("a refused message becomes failed, blocks later ones, and Retry re-queues it", () => {
    let q = enqueue(enqueue([], e("a", { now: 1000 })), e("b", { now: 2000 }));
    q = release(claim(q, "a", 1000), "a", { network: false, error: "too long", now: 1000 });
    expect(q[0]!.state).toBe("failed");
    expect(nextDue(q, "s1", 9999)).toBeNull();
    q = retryNow(q, "a", 5000);
    expect(nextDue(q, "s1", 5000)?.id).toBe("a");
    expect(q[0]!.lastError).toBeUndefined();
  });

  it("after a restart an in-flight entry is re-queued flagged maybeDelivered; stale entries are dropped", () => {
    const sending: OutboxEntry = { ...e("a", { now: 1000 }), state: "sending", attempts: 1 };
    const old: OutboxEntry = { ...e("old", { now: 1 }) };
    const q = recover([sending, old], 1000 + 60_000);
    expect(q).toHaveLength(2);
    const afterTwoWeeks = recover([old], 15 * 86_400_000);
    expect(afterTwoWeeks).toEqual([]);
    expect(q[0]).toMatchObject({ state: "queued", maybeDelivered: true });
  });

  it("does not resend a message the transcript already has", () => {
    const entry = { text: "Book me a table  for two", createdAt: 10_000 };
    const msgs = [{ role: "user", text: "Book me a table for two", at: 12_000 }];
    expect(alreadyDelivered(entry, msgs)).toBe(true);
    expect(alreadyDelivered(entry, [{ role: "user", text: "Book me a table for two", at: 1_000 }])).toBe(false); // an older identical message
    expect(alreadyDelivered(entry, [{ role: "assistant", text: "Book me a table for two", at: 12_000 }])).toBe(false);
    expect(alreadyDelivered(entry, [{ role: "user", text: "[voice] book me a table for two".replace("book", "Book"), at: 12_000 }])).toBe(true);
  });

  it("parses stored queues defensively", () => {
    expect(parseQueue(null)).toEqual([]);
    expect(parseQueue([{ id: 1 }, null, { id: "a", text: "hi", createdAt: 5, sessionId: null, state: "weird" }])).toEqual([
      { id: "a", sessionId: null, text: "hi", createdAt: 5, attempts: 0, nextAt: 5, state: "queued" },
    ]);
    const full = enqueue([], newEntry({ id: "z", sessionId: "s", text: "t", files: [], metadata: {}, now: 7 }));
    expect(parseQueue(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });
});

describe("drafts", () => {
  it("keeps, trims and clears drafts", () => {
    let d = setDraft({}, draftKey(null), "hello", 1000);
    expect(d).toEqual({ new: { text: "hello", at: 1000 } });
    expect(setDraft(d, "new", "hello", 2000)).toBe(d);
    expect(getDraft(d, "new", 1500)).toBe("hello");
    expect(getDraft(d, "new", 1000 + 15 * 86_400_000)).toBe("");
    expect(setDraft(d, "new", "   ", 3000)).toEqual({});
    expect(setDraft({}, "x", "  ", 1)).toEqual({});
    expect(setDraft({}, "s1", "a".repeat(DRAFT_MAX_CHARS + 50), 1)["s1"]!.text).toHaveLength(DRAFT_MAX_CHARS);
    expect(draftKey("abc")).toBe("abc");
  });
  it("drops expired or malformed drafts on load", () => {
    const day = 86_400_000;
    expect(parseDrafts({ a: { text: "ok", at: 20 * day }, b: { text: "", at: 20 * day }, c: 5, d: { text: "old", at: 1 } }, 20 * day + 100)).toEqual({ a: { text: "ok", at: 20 * day } });
    expect(parseDrafts([], 1)).toEqual({});
  });
  it("keeps uploaded files with the draft, also with no text", () => {
    const f = { id: "f_aaaaaaaaaaaaaaaaaaaa", name: "a.png", mime: "image/png", size: 3, kind: "image" as const, local: "file:///x.png" };
    let d = setDraft({}, "new", "", 1, [f]);
    expect(getDraftFiles(d, "new", 2)).toEqual([{ id: f.id, name: "a.png", mime: "image/png", size: 3, kind: "image" }]);
    d = setDraft(d, "new", "about this", 3); // text-only save keeps the files
    expect(getDraftFiles(d, "new", 4)).toHaveLength(1);
    expect(parseDrafts(JSON.parse(JSON.stringify(d)), 5)).toEqual(d);
    expect(parseDrafts({ x: { text: "", at: 1, files: [{ id: 1 }] } }, 2)).toEqual({});
    expect(setDraft(d, "new", "", 6, [])).toEqual({});
  });
});

describe("flush loop against a flaky server (nothing double-sends, order is kept)", () => {
  it("delivers each message exactly once across drops, restarts and duplicate answers", () => {
    const serverHas: string[] = []; // what the "server" stored, by client id
    const take = (id: string) => { if (serverHas.includes(id)) return "duplicate" as const; serverHas.push(id); return "ok" as const; };
    let now = 1_000;
    let q: OutboxEntry[] = [];
    for (const id of ["m1", "m2", "m3"]) q = enqueue(q, newEntry({ id, sessionId: "s", text: id, now: now++ }));

    // Try 1: m1 reaches the server but the reply is lost (network error after the server took it).
    q = claim(q, nextDue(q, "s", now)!.id, now);
    take("m1");
    q = release(q, "m1", { network: true, now, maybeDelivered: true });
    // App is killed and reopened with m1 mid-retry.
    q = recover(q.map((x) => (x.id === "m1" ? { ...x, state: "sending" as const } : x)), now + 5);
    now += 60_000;
    // m1 is checked against the transcript, found, and completed without sending again.
    const first = nextDue(q, "s", now)!;
    expect(first.id).toBe("m1");
    q = claim(q, "m1", now);
    expect(alreadyDelivered(first, serverHas.map((id) => ({ role: "user", text: id, at: now - 1 })))).toBe(true);
    q = complete(q, "m1");
    // m2 goes out; m3 waits for it.
    q = claim(q, nextDue(q, "s", now)!.id, now);
    expect(nextDue(q, "s", now)).toBeNull();
    expect(take("m2")).toBe("ok");
    q = complete(q, "m2");
    // m3: a duplicate answer from the server is treated as delivered.
    q = claim(q, nextDue(q, "s", now)!.id, now);
    take("m3");
    expect(take("m3")).toBe("duplicate");
    q = complete(q, "m3");
    expect(q).toEqual([]);
    expect(serverHas).toEqual(["m1", "m2", "m3"]);
  });
});

describe("alreadyDelivered (attachment-only)", () => {
  it("never matches an empty-text message by text alone", () => {
    expect(alreadyDelivered({ text: "", createdAt: 1000 }, [{ role: "user", text: "", at: 1500 }])).toBe(false);
    expect(alreadyDelivered({ text: "yes", createdAt: 1000 }, [{ role: "user", text: "yes", at: 1500 }])).toBe(true);
  });
});

describe("head-of-line blocking", () => {
  it("a failed head holds later messages in that chat only, and they stay in order", () => {
    let q: OutboxEntry[] = [];
    q = enqueue(q, e("a", { now: 1000 })); q = enqueue(q, e("b", { now: 2000 })); q = enqueue(q, e("x", { sessionId: "s2", now: 1500 }));
    q = release(claim(q, "a", 5000), "a", { network: false, error: "refused", now: 5000 });
    expect(q.find((x) => x.id === "a")!.state).toBe("failed");
    expect(blockedBy(q, "b")?.id).toBe("a");
    expect(blockedBy(q, "a")).toBeNull();
    expect(blockedBy(q, "x")).toBeNull();
    expect(nextDue(q, "s1", 9000)).toBeNull(); // b does not send past the failed message
    expect(nextDue(q, "s2", 9000)?.id).toBe("x");
    expect(forSession(q, "s1").map((x) => x.id)).toEqual(["a", "b"]);
    q = retryNow(q, "a", 9000);
    expect(blockedBy(q, "b")).toBeNull();
    expect(nextDue(q, "s1", 9000)?.id).toBe("a");
  });
});
