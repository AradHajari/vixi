// Cross-device "done" / "needs your input" notices: run-state transitions reported by the instance -> push kinds,
// dedupe per (session, run, kind), and the web push provider (token validation, VAPID, aes128gcm payload, 410 drops).
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pushTokens } from "../src/db/schema";
import { sessionNotice } from "../src/services/sessions";
import { instanceToken, instHeaders, makeApp, signup, type TestApp } from "./helpers";

const vapid = createECDH("prime256v1"); vapid.generateKeys();
const VAPID_PUBLIC_KEY = vapid.getPublicKey().toString("base64url");
const VAPID_PRIVATE_KEY = vapid.getPrivateKey().toString("base64url");

const ua = createECDH("prime256v1"); ua.generateKeys();
const authSecret = randomBytes(16);
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123";
const SUB = JSON.stringify({ endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") } });

const hmac = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();
const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, len: number) => hmac(hmac(salt, ikm), Buffer.concat([info, Buffer.from([1])])).subarray(0, len);
/** Receiver side of RFC 8291, to prove the payload decrypts. */
function decrypt(body: Buffer) {
  const salt = body.subarray(0, 16); const idlen = body[20]!; const asPublic = body.subarray(21, 21 + idlen);
  const ikm = hkdf(authSecret, ua.computeSecret(asPublic), Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32);
  const d = createDecipheriv("aes-128-gcm", hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16), hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12));
  const ct = body.subarray(21 + idlen);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(pt[pt.length - 1]).toBe(2);
  return JSON.parse(pt.subarray(0, pt.length - 1).toString());
}

let status = 201;
const calls: Array<{ headers: Record<string, string>; payload: { title: string; body: string; url: string; kind: string; data: Record<string, unknown> } }> = [];
let t: TestApp;
beforeAll(async () => {
  t = await makeApp({ env: { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY }, fetch: async (url, init) => {
    expect(url).toBe(ENDPOINT);
    calls.push({ headers: init.headers as Record<string, string>, payload: decrypt(Buffer.from(init.body as Uint8Array)) });
    return new Response(null, { status });
  } });
});
afterAll(async () => { await t?.close(); });

const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); };

describe("session notices", () => {
  it("maps transitions to kinds", () => {
    const r = (runState: string) => ({ id: "s", runId: "run_1", runState: runState as never, title: "T" });
    expect(sessionNotice(undefined, r("waiting_for_approval"))?.kind).toBe("session_input");
    expect(sessionNotice("running", r("waiting_for_approval"))?.kind).toBe("session_input");
    expect(sessionNotice("waiting_for_approval", r("waiting_for_approval"))).toBeNull();
    expect(sessionNotice("running", r("completed"))?.kind).toBe("session_done");
    expect(sessionNotice("waiting_for_approval", r("failed"))).toMatchObject({ kind: "session_done", failed: true });
    expect(sessionNotice("running", r("cancelled"))).toBeNull();
    expect(sessionNotice(undefined, r("completed"))).toBeNull();
    expect(sessionNotice("idle", r("completed"))).toBeNull();
    expect(sessionNotice("completed", r("completed"))).toBeNull();
  });

  it("validates webpush tokens, serves the VAPID key, pushes on transitions once per run+kind and drops expired subscriptions", async () => {
    const s = await signup(t);
    const url = `/v1/devices/${s.auth.device.id}/push-token`;
    const post = (token: string) => t.app.inject({ method: "POST", url, headers: s.headers, payload: { token, provider: "webpush" } });
    const bad = (o: object) => JSON.stringify({ ...JSON.parse(SUB), ...o });
    expect((await post("not json at all")).statusCode).toBe(400);
    expect((await post(bad({ endpoint: "https://evil.example.com/push" }))).statusCode).toBe(400);
    expect((await post(bad({ endpoint: "http://fcm.googleapis.com/x" }))).statusCode).toBe(400);
    expect((await post(bad({ keys: { p256dh: "AAAA", auth: authSecret.toString("base64url") } }))).statusCode).toBe(400);
    expect((await post(SUB)).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: "/v1/push/vapid" })).json()).toEqual({ publicKey: VAPID_PUBLIC_KEY });

    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const now = t.clock.now();
    let seq = 0;
    const report = async (runState: string, runId: string) => {
      const r = await t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: h, payload: { sessions: [{ id: "api_n", title: "Trip plan", runState, runId, lastSeq: ++seq, lastActive: now + seq }] } });
      expect(r.statusCode, r.body).toBe(200);
    };
    await report("running", "run_1");
    await report("waiting_for_approval", "run_1");
    await until(() => calls.length >= 1);
    expect(calls[0]!.payload).toEqual({ title: "Vixi AI", body: "A chat needs your OK to continue", url: "/app?s=api_n", kind: "session_input", data: { sessionId: "api_n", runId: "run_1", title: "Trip plan" } });
    expect(calls[0]!.headers["content-encoding"]).toBe("aes128gcm");
    // VAPID JWT is signed by our key for the endpoint's origin.
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(calls[0]!.headers.authorization!)!;
    expect(m[4]).toBe(VAPID_PUBLIC_KEY);
    expect(JSON.parse(Buffer.from(m[2]!, "base64url").toString())).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "mailto:support@vixi.example" });
    const pub = vapid.getPublicKey();
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m[3]!, "base64url"))).toBe(true);

    // Back to running and waiting again in the same run: deduped. Then done.
    await report("running", "run_1");
    await report("waiting_for_approval", "run_1");
    await report("completed", "run_1");
    await until(() => calls.length >= 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.map((c) => c.payload.kind)).toEqual(["session_input", "session_done"]);
    expect(calls[1]!.payload.body).toBe("A chat is done");

    // Cancelled never notifies; a failed run does.
    await report("running", "run_2");
    await report("cancelled", "run_2");
    await report("running", "run_3");
    await report("failed", "run_3");
    await until(() => calls.length >= 3);
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.map((c) => c.payload.body)).toEqual(["A chat needs your OK to continue", "A chat is done", "A chat stopped with an error"]);

    // The push service says the subscription is gone: token dropped.
    status = 410;
    await report("running", "run_4");
    await report("completed", "run_4");
    await until(() => calls.length >= 4);
    await new Promise((r) => setTimeout(r, 100));
    expect(await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, s.auth.user.id))).toHaveLength(0);
  });
});
