import { HermesApiError, HermesClient, deviceKeyFromSeed, memoryStore } from "@hermes/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 1 });
let urls: { apiUrl: string; edgeUrl: string };
const mk = (seed: number) => {
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(seed));
  return new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "ios" } });
};
const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 25)); };
const env = { appVersion: "0.1.0", platform: "ios", osVersion: "26.1", device: "iPhone", online: true, screen: "/session/:id", signedIn: true };
const status = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return e instanceof HermesApiError ? e.status : -1; } };

beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

describe("POST /v1/feedback (shake-to-report)", () => {
  it("stores a report once, however many times it is sent", async () => {
    const c = mk(41);
    await c.signup("fb@example.com", "password123", "F");
    const a = await c.sendFeedback("rep_abc123", { note: "It froze on the home screen", env, screenshot: { mime: "image/jpeg", base64: "/9j/4AAQSkZJRg==" } });
    expect(a).toEqual({ id: "rep_abc123", received: true });
    await c.sendFeedback("rep_abc123", { note: "It froze on the home screen", env });
    await c.sendFeedback("rep_other1", { note: "Second one", env });
    const list = await c.request<Array<{ id: string; screenshotBytes: number }>>("api", "/v1/test/feedback");
    expect(list.map((x) => x.id)).toEqual(["rep_abc123", "rep_other1"]);
    expect(list[0]!.screenshotBytes).toBeGreaterThan(0);
  });

  it("requires sign-in and validates the body", async () => {
    const c = mk(42);
    expect(await status(c.sendFeedback("rep_zzzzzz", { note: "x", env }))).toBe(401);
    await c.signup("fb2@example.com", "password123", "F");
    expect(await status(c.sendFeedback("rep_empty1", { note: "   ", env }))).toBe(400);
    expect(await status(c.sendFeedback("rep_long01", { note: "x".repeat(2001), env }))).toBe(400);
    expect(await status(c.sendFeedback("bad id!", { note: "x", env }))).toBe(400);
    expect(await status(c.sendFeedback("rep_noenv", { note: "x" }))).toBe(400);
    expect(await status(c.sendFeedback("rep_badsh", { note: "x", env, screenshot: { mime: "text/html", base64: "AAAA" } }))).toBe(400);
    expect(await status(c.sendFeedback("rep_huge1", { note: "x", env, screenshot: { mime: "image/png", base64: "A".repeat(2_000_001) } }))).toBe(413);
    expect(await status(c.sendFeedback("rep_secret", { note: "my token is Bearer abcdefghijklmnop", env }))).toBe(400);
    expect(await status(c.request("api", "/v1/feedback", { method: "POST", json: { id: "rep_mism01", note: "x", env }, headers: { "idempotency-key": "other" } }))).toBe(400);
  });
});

describe("chat Idempotency-Key (offline queue)", () => {
  it("answers 409 duplicate_message for a message that was already taken", async () => {
    const c = mk(43);
    await c.signup("idem@example.com", "password123", "I");
    await until(async () => (await c.instance()).status === "running");
    const s = await c.createSession();
    const ev: string[] = [];
    await c.chat(s.id, "hello", (e) => ev.push(e.type), undefined, undefined, undefined, { idempotencyKey: "m-1" });
    expect(ev).toContain("run.completed");
    let code = "";
    try { await c.chat(s.id, "hello", () => undefined, undefined, undefined, undefined, { idempotencyKey: "m-1" }); } catch (e) { code = e instanceof HermesApiError ? `${e.status} ${e.code}` : String(e); }
    expect(code).toBe("409 duplicate_message");
    expect((await c.messages(s.id)).filter((m) => m.role === "user")).toHaveLength(1);
    await c.chat(s.id, "hello again", () => undefined, undefined, undefined, undefined, { idempotencyKey: "m-2" });
    expect((await c.messages(s.id)).filter((m) => m.role === "user")).toHaveLength(2);
  });
});

describe("POST /v1/feedback kind content (Report this answer)", () => {
  it("accepts a message id with no note, requires the id, and refuses a screenshot", async () => {
    const c = mk(44);
    await c.signup("fb3@example.com", "password123", "F");
    expect(await c.sendFeedback("rep_ans001", { kind: "content", messageId: "msg_1", env })).toEqual({ id: "rep_ans001", received: true });
    expect(await status(c.sendFeedback("rep_ans002", { kind: "content", env }))).toBe(400);
    expect(await status(c.sendFeedback("rep_ans003", { kind: "content", messageId: "m", env, screenshot: { mime: "image/jpeg", base64: "AAAA" } }))).toBe(400);
    const list = await c.request<Array<{ id: string; kind: string; messageId: string | null; note: string }>>("api", "/v1/test/feedback");
    expect(list.find((x) => x.id === "rep_ans001")).toMatchObject({ kind: "content", messageId: "msg_1", note: "" });
  });
});
