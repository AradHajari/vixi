// Edge tunnel re-check: a sandbox token that control no longer accepts (slept, rotated, account gone) is reported invalid,
// and the change is announced on the revocations feed as `tunnels:<userId>`.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REVOCATIONS_CHANNEL } from "../src/lib/events";
import { edgeHeaders, instanceToken, listen, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const check = async (tunnels: Array<{ userId: string; tokenHash: string }>) =>
  (await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-check", headers: edgeHeaders, payload: { tunnels } })).json().valid as string[];

describe("tunnel-check", () => {
  it("accepts the live token, refuses it after a sleep and announces the change; a new wake's token counts", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const tok = instanceToken(t, uid);
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: tok } })).statusCode).toBe(200);
    expect(await check([{ userId: uid, tokenHash: hash(tok) }])).toEqual([hash(tok)]);
    // Another person's id with this token is not a match.
    expect(await check([{ userId: "00000000-0000-4000-8000-000000000000", tokenHash: hash(tok) }])).toEqual([]);

    const sub = await listen([REVOCATIONS_CHANNEL]);
    try {
      await t.ctx.orchestrator.sleep(uid, { force: true, wait: true });
      await sub.waitFor((m) => m.message === `tunnels:${uid}`);
    } finally { sub.close(); }
    expect(await check([{ userId: uid, tokenHash: hash(tok) }])).toEqual([]);

    await t.ctx.orchestrator.wake(uid, "test");
    const fresh = instanceToken(t, uid);
    expect(fresh).not.toBe(tok);
    expect(await check([{ userId: uid, tokenHash: hash(fresh) }, { userId: uid, tokenHash: hash(tok) }])).toEqual([hash(fresh)]);
  });

  it("needs the edge secret and well-formed hashes", async () => {
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-check", payload: { tunnels: [] } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-check", headers: edgeHeaders, payload: { tunnels: [{ userId: "u", tokenHash: "nothex" }] } })).statusCode).toBe(400);
  });
});
