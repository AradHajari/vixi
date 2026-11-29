// POST /v1/feedback: validation as in the mock, idempotent by id, credential backstop, rate limit, sink.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { feedback } from "../src/db/schema";
import { json, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const hooked: string[] = [];
beforeAll(async () => {
  t = await makeApp({ env: { FEEDBACK_WEBHOOK_URL: "https://hooks.test/feedback" }, fetch: (url, init) => { if (url === "https://hooks.test/feedback") { hooked.push(String(init.body)); return json(200, {}); } return json(404, {}); } });
});
afterAll(async () => { await t?.close(); });

const env = { appVersion: "0.1.0", platform: "ios", osVersion: "26.1", device: "iPhone", online: true, screen: "/session/:id", signedIn: true };
const post = (s: { headers: Record<string, string> } | null, id: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  t.app.inject({ method: "POST", url: "/v1/feedback", headers: { ...(s?.headers ?? {}), "idempotency-key": id, ...headers }, payload: { id, note: "It froze on the home screen", env, ...extra } });

describe("POST /v1/feedback", () => {
  it("kind content: needs messageId, empty note ok, no screenshot, stored with kind and message_id", async () => {
    const s = await signup(t);
    const c = (id: string, extra: Record<string, unknown>) => t.app.inject({ method: "POST", url: "/v1/feedback", headers: { ...s.headers, "idempotency-key": id }, payload: { id, env, kind: "content", ...extra } });
    expect((await c("rep_c00001", { note: "" })).statusCode).toBe(400);
    expect((await c("rep_c00002", { messageId: "m_1", screenshot: { mime: "image/jpeg", base64: "/9j/4AAQ" } })).statusCode).toBe(400);
    expect((await c("rep_c00003", { messageId: "m_1" })).statusCode).toBe(201);
    const [row] = await t.ctx.db.select().from(feedback).where(eq(feedback.id, "rep_c00003"));
    expect(row).toMatchObject({ kind: "content", messageId: "m_1", note: "" });
    expect(hooked.pop()).toContain("Answer report rep_c00003 (message m_1)"); // keep the shared webhook count for the next test
  });

  it("stores once: 201 then 200, screenshot to the blob store, webhook once without the image", async () => {
    const s = await signup(t);
    const a = await post(s, "rep_abc123", { screenshot: { mime: "image/jpeg", base64: "/9j/4AAQSkZJRg==" } });
    expect(a.statusCode, a.body).toBe(201);
    expect(a.json()).toEqual({ id: "rep_abc123", received: true });
    expect((await post(s, "rep_abc123")).statusCode).toBe(200);
    expect((await post(s, "rep_other1")).statusCode).toBe(201);
    const rows = await t.ctx.db.select().from(feedback).where(eq(feedback.userId, s.auth.user.id));
    expect(rows.map((r) => r.id).sort()).toEqual(["rep_abc123", "rep_other1"]);
    const withShot = rows.find((r) => r.id === "rep_abc123")!;
    expect(withShot.screenshotKey).toMatch(/^feedback\/.+\.jpg$/);
    expect((await t.ctx.blobs.driver.get(withShot.screenshotKey!))!.bytes).toBeGreaterThan(0);
    expect(hooked).toHaveLength(2);
    expect(hooked.join("")).not.toContain("/9j/4AAQ");
  });

  it("works signed out; a bad token is 401, not anonymous", async () => {
    expect((await post(null, "rep_anon01")).statusCode).toBe(201);
    expect((await post(null, "rep_anon01")).statusCode).toBe(200);
    expect((await post(null, "rep_anon02", {}, { authorization: "Bearer nope" })).statusCode).toBe(401);
  });

  it("rejects bad input like the mock", async () => {
    const s = await signup(t);
    expect((await post(s, "x")).statusCode).toBe(400);
    expect((await post(s, "rep_mism01", {}, { "idempotency-key": "other" })).statusCode).toBe(400);
    expect((await post(s, "rep_note01", { note: "  " })).statusCode).toBe(400);
    expect((await post(s, "rep_note02", { note: "x".repeat(2001) })).statusCode).toBe(400);
    expect((await post(s, "rep_envx01", { env: { a: { b: 1 } } })).statusCode).toBe(400);
    expect((await post(s, "rep_shot01", { screenshot: { mime: "image/gif", base64: "AAAA" } })).statusCode).toBe(400);
    expect((await post(s, "rep_big001", { screenshot: { mime: "image/png", base64: "A".repeat(2_000_004) } })).statusCode).toBe(413);
  });

  it("refuses anything that looks like a credential, and stores nothing", async () => {
    const s = await signup(t);
    for (const [i, note] of ["my token is Bearer abcdefgh12345678", "key sk-abcdefghijklmnop1234", "jwt eyJhbGciOiJI.eyJzdWIiOiIx.abcdefghijk"].entries()) {
      const r = await post(s, `rep_sec00${i}`, { note });
      expect(r.statusCode).toBe(400);
      expect(r.json().error.code).toBe("contains_secret");
    }
    expect((await post(s, "rep_sec100", { env: { ...env, screen: "Bearer abcdefgh12345678" } })).json().error.code).toBe("contains_secret");
    expect(await t.ctx.db.select().from(feedback).where(eq(feedback.userId, s.auth.user.id))).toHaveLength(0);
  });

  it("rate limits to 5 new reports an hour per user", async () => {
    const s = await signup(t);
    for (let i = 0; i < 5; i++) expect((await post(s, `rep_rate0${i}`)).statusCode).toBe(201);
    expect((await post(s, "rep_rate09")).statusCode).toBe(429);
    expect((await post(s, "rep_rate00")).statusCode).toBe(200); // a retry of a stored one still answers
  });
});
