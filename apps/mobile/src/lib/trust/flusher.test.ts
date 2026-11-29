import { HermesApiError } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { flushOutbox, type FlushDeps } from "./flusher";
import { claim, complete, enqueue, newEntry, rebind, release, wake, type OutboxEntry } from "./outbox";

function harness(opts: { mounted?: Array<string | null>; online?: boolean; signedIn?: boolean; chat?: FlushDeps["chat"]; transcript?: Array<{ role: string; text: string; at: number }> } = {}) {
  let q: OutboxEntry[] = [];
  const log: string[] = [];
  const created: string[] = [];
  const d: FlushDeps = {
    now: () => 10_000,
    online: () => opts.online ?? true,
    signedIn: () => opts.signedIn ?? true,
    queue: () => q,
    mounted: (s) => (opts.mounted ?? []).includes(s),
    claim: (id) => { const n = claim(q, id, 10_000); if (n === q) return null; q = n; return q.find((x) => x.id === id) ?? null; },
    complete: (id) => { q = complete(q, id); log.push(`done:${id}`); },
    release: (id, r) => { q = release(q, id, r); log.push(`release:${id}:${r.network ? "net" : "fail"}`); },
    rebind: (id, s) => { q = rebind(q, id, s); },
    createSession: async (t) => { created.push(t); return "new1"; },
    userMessages: async () => opts.transcript ?? [],
    chat: opts.chat ?? (async (sid, e) => { log.push(`chat:${sid}:${e.text}`); }),
    markOffline: () => log.push("offline"), markOnline: () => {},
    title: (t) => t,
  };
  return { d, add: (e: OutboxEntry) => { q = enqueue(q, e); }, q: () => q, log, created };
}
const e = (id: string, sessionId: string | null, now = 1000, text = `t-${id}`) => newEntry({ id, sessionId, text, now });

describe("global outbox flusher", () => {
  it("sends queued messages for chats that are not open, oldest first per chat", async () => {
    const h = harness({ mounted: ["open"] });
    h.add(e("b", "s1", 2000)); h.add(e("a", "s1", 1000)); h.add(e("x", "s2", 1500)); h.add(e("o", "open", 1200));
    expect(await flushOutbox(h.d)).toBe(3);
    expect(h.log.filter((l) => l.startsWith("chat:"))).toEqual(["chat:s1:t-a", "chat:s2:t-x", "chat:s1:t-b"]);
    expect(h.q().map((x) => x.id)).toEqual(["o"]); // the open chat's own hook owns this one
  });

  it("does nothing while offline or signed out", async () => {
    const off = harness({ online: false }); off.add(e("a", "s1"));
    expect(await flushOutbox(off.d)).toBe(0);
    const out = harness({ signedIn: false }); out.add(e("a", "s1"));
    expect(await flushOutbox(out.d)).toBe(0);
    expect(out.q()).toHaveLength(1);
  });

  it("creates the session for a queued new chat and rebinds it", async () => {
    const h = harness(); h.add(e("n", null, 1000, "hello"));
    expect(await flushOutbox(h.d)).toBe(1);
    expect(h.created).toEqual(["hello"]);
    expect(h.log).toContain("chat:new1:hello");
  });

  it("is idempotent: a message already in the transcript is not sent again, and 409 duplicate completes it", async () => {
    const h = harness({ transcript: [{ role: "user", text: "t-a", at: 1000 }] });
    h.add({ ...e("a", "s1"), maybeDelivered: true });
    expect(await flushOutbox(h.d)).toBe(1);
    expect(h.log.some((l) => l.startsWith("chat:"))).toBe(false);
    const dup = harness({ chat: async () => { throw new HermesApiError(409, "duplicate_message", "dup"); } });
    dup.add(e("a", "s1"));
    await flushOutbox(dup.d);
    expect(dup.q()).toHaveLength(0);
  });

  it("keeps the message with backoff on no signal, and marks refusals failed", async () => {
    const h = harness({ chat: async () => { throw new TypeError("Network request failed"); } });
    h.add(e("a", "s1"));
    expect(await flushOutbox(h.d)).toBe(0);
    expect(h.log).toContain("offline");
    expect(h.q()[0]).toMatchObject({ state: "queued", maybeDelivered: true });
    const f = harness({ chat: async () => { throw new HermesApiError(400, "bad", "no"); } });
    f.add(e("a", "s1"));
    await flushOutbox(f.d);
    expect(f.q()[0]).toMatchObject({ state: "failed" });
    expect(wake(f.q(), 99999)[0]!.state).toBe("failed");
  });

  it("keeps a message queued (never Not sent) while another run is live on the chat (409 run_active)", async () => {
    const h = harness({ chat: async () => { throw new HermesApiError(409, "run_active", "busy"); } });
    h.add(e("a", "s1"));
    expect(await flushOutbox(h.d)).toBe(0);
    expect(h.log).toContain("release:a:net");
    expect(h.log).not.toContain("offline");
    expect(h.q()[0]).toMatchObject({ state: "queued" });
    expect(h.q()[0]!.maybeDelivered).toBeFalsy();
  });

  it("an error after the server started replying completes the entry (no double send)", async () => {
    const h = harness({ chat: async (_s, _e, on) => { on(); throw new TypeError("Network request failed"); } });
    h.add(e("a", "s1"));
    await flushOutbox(h.d);
    expect(h.q()).toHaveLength(0);
  });

  it("respects head-of-line blocking: a failed message stops later ones in its chat, not other chats", async () => {
    const h = harness();
    h.add({ ...e("a", "s1", 1000), state: "failed" }); h.add(e("b", "s1", 2000)); h.add(e("x", "s2", 1500));
    expect(await flushOutbox(h.d)).toBe(1);
    expect(h.log.filter((l) => l.startsWith("chat:"))).toEqual(["chat:s2:t-x"]);
    expect(h.q().map((q) => q.id)).toEqual(["a", "b"]);
  });
});

describe("isWaking (QA-028)", () => {
  it("is true for the capacity queue and a waking instance only", async () => {
    const { isWaking } = await import("./flusher");
    expect(isWaking(new HermesApiError(429, "instance_unavailable", "in line"))).toBe(true);
    expect(isWaking(new HermesApiError(503, "instance_asleep", "asleep"))).toBe(true);
    expect(isWaking(new HermesApiError(500, "boom", "x"))).toBe(false);
    expect(isWaking(new Error("x"))).toBe(false);
  });
});
