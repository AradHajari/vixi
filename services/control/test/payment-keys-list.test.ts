// GET /v1/devices/payment-keys: a paired computer fetches the user's phone payment public keys to verify phone-signed approvals.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const get = (headers: Record<string, string>) => t.app.inject({ method: "GET", url: "/v1/devices/payment-keys", headers });

describe("device payment keys list", () => {
  it("lists only this user's non-revoked phones that registered a key; a paired computer can read it", async () => {
    const u = await signup(t);
    const other = await signup(t);
    const phoneKey = newKey(), otherKey = newKey();
    expect((await t.app.inject({ method: "POST", url: "/v1/devices/payment-key", headers: u.headers, payload: { publicKey: phoneKey.publicKey } })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "POST", url: "/v1/devices/payment-key", headers: other.headers, payload: { publicKey: otherKey.publicKey } })).statusCode).toBe(200);

    // a paired computer (node device) of the same user
    const nodeKey = newKey();
    const st = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: "Mac", os: "macos", publicKey: nodeKey.publicKey } })).json();
    await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code: st.code } });
    const p = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId: st.pairingId } })).json();
    const node = { authorization: `Bearer ${p.accessToken}` };

    const r = await get(node);
    expect(r.statusCode, r.body).toBe(200);
    const keys = r.json().keys as Array<{ deviceId: string; publicKey: string; platform: string }>;
    expect(keys).toHaveLength(1);                                   // not the node, not the other user's phone
    expect(keys[0]).toMatchObject({ deviceId: u.auth.device.id, publicKey: phoneKey.publicKey, platform: "ios" });
    expect(JSON.stringify(r.json())).not.toContain(otherKey.publicKey);
    expect(Object.keys(keys[0]!).sort()).toEqual(["deviceId", "name", "platform", "publicKey", "registeredAt"]);   // public material only

    // the user's own phone sees the same list; no sign-in, no list
    expect((await get(u.headers)).json().keys).toHaveLength(1);
    expect((await get({})).statusCode).toBe(401);
  });

  it("a revoked phone's key is no longer offered", async () => {
    const u = await signup(t);
    const { devices } = await import("../src/db/schema");
    await t.ctx.db.insert(devices).values([
      { userId: u.auth.user.id, name: "Old phone", platform: "android", publicKey: newKey().publicKey, paymentPublicKey: newKey().publicKey, paymentKeyAt: new Date(), revokedAt: new Date() },
      { userId: u.auth.user.id, name: "Current phone", platform: "android", publicKey: newKey().publicKey, paymentPublicKey: "C".repeat(43), paymentKeyAt: new Date() },
    ]);
    const keys = (await get(u.headers)).json().keys as Array<{ name: string }>;
    expect(keys.map((k) => k.name)).toEqual(["Current phone"]);
  });
});
