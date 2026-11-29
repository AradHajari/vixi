// GET /v1/devices `replacedBy`: an offline browser device that a newer one (same os, same base name) took over after a
// re-install of the extension. Computed per request, nothing stored, nothing revoked.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const PREFIX = vi.hoisted(() => {
  const p = `hermes-rd-${Math.random().toString(36).slice(2, 8)}`;
  process.env.REDIS_CHANNEL_PREFIX = p;
  return p;
});

import { makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

async function pair(h: Record<string, string>, name: string, os: string) {
  const key = newKey();
  const st = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name, os, publicKey: key.publicKey } })).json() as { code: string; pairingId: string };
  const ap = await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: h, payload: { code: st.code } });
  expect(ap.statusCode, ap.body).toBe(200);
  t.clock.advance(60_000);
  return (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId: st.pairingId } })).json().deviceId as string;
}
const list = async (h: Record<string, string>) => (await t.app.inject({ method: "GET", url: "/v1/devices", headers: h })).json() as Array<{ id: string; name: string; replacedBy?: string | null }>;
const online = async (id: string) => { await t.ctx.redis.set(`${PREFIX}:online:_edge`, "x", "EX", 60); await t.ctx.redis.set(`${PREFIX}:online:${id}`, "x", "EX", 60); };

describe("GET /v1/devices replacedBy", () => {
  it("names the newest same-browser device on every older offline one, and never revokes anything", async () => {
    const u = await signup(t);
    const a = await pair(u.headers, "Chrome on Mac", "chrome");
    const b = await pair(u.headers, "Chrome on Mac", "chrome"); // control names it "Chrome on Mac 2"
    const c = await pair(u.headers, "Chrome on Mac", "chrome");
    await online(c);
    const rows = await list(u.headers);
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by(b).name).toBe("Chrome on Mac 2");
    expect(by(a).replacedBy).toBe(c);
    expect(by(b).replacedBy).toBe(c);
    expect(by(c).replacedBy).toBeUndefined();
    expect(rows.filter((r) => [a, b, c].includes(r.id))).toHaveLength(3); // still all listed
  });

  it("an older one that is online, another browser, or another account is not replaced", async () => {
    const u = await signup(t);
    const other = await signup(t);
    const a = await pair(u.headers, "Chrome on Mac", "chrome");
    const s = await pair(u.headers, "Safari on Mac", "safari");
    await pair(other.headers, "Chrome on Mac", "chrome");
    const c = await pair(u.headers, "Chrome on Mac", "chrome");
    await online(c); await online(a);
    const rows = await list(u.headers);
    expect(rows.find((r) => r.id === a)!.replacedBy).toBeUndefined();
    expect(rows.find((r) => r.id === s)!.replacedBy).toBeUndefined();
    expect((await list(other.headers)).every((r) => r.replacedBy === undefined)).toBe(true);
  });
});
