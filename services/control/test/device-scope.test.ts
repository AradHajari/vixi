// Security 2026-11-11: paired computers and browser extensions are scoped devices, not account sessions; requireAdmin
// needs role + a currently listed address + a verified inbox.
import { refreshSigningString } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { decodeJwt } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { devices, users } from "../src/db/schema";
import { signAccess } from "../src/lib/auth";
import { REVOKED_SET } from "../src/lib/events";
import { grantPlan, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { ADMIN_EMAILS: "boss@example.com" } }); });
afterAll(async () => { await t?.close(); });

type Owner = Awaited<ReturnType<typeof signup>>;
async function pair(owner: Owner, os: string) {
  const key = newKey();
  const { code, pairingId } = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: `My ${os}`, os, publicKey: key.publicKey } })).json();
  expect((await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: owner.headers, payload: { code } })).statusCode).toBe(200);
  const p = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
  return { key, deviceId: p.deviceId as string, accessToken: p.accessToken as string, refreshToken: p.refreshToken as string, headers: { authorization: `Bearer ${p.accessToken}` } };
}
const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, headers: Record<string, string>, payload?: object) =>
  t.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

describe("device scope", () => {
  it("a paired computer may report and poll Settings > Coding agents (hermes_node coding_sync), nothing else under /v1/coding", async () => {
    const owner = await signup(t);
    const node = await pair(owner, "macos");
    expect((await call("PUT", "/v1/coding/report", node.headers, { computerName: "Mac", agents: {} })).statusCode).toBe(200);
    expect((await call("GET", "/v1/coding/requests", node.headers)).statusCode).toBe(200);
    for (const [m, url] of [["GET", "/v1/coding/agents"], ["GET", "/v1/coding/usage"], ["POST", "/v1/coding/agents/codex/check"]] as const) {
      expect([m, url, (await call(m, url, node.headers, {})).statusCode]).toEqual([m, url, 403]);
    }
  });

  it("a paired computer's token carries scp=node and only reaches the node's routes", async () => {
    const owner = await signup(t);
    await grantPlan(t, owner.auth.user.id, "pro"); // more than one computer
    const other = await pair(owner, "macos");
    const node = await pair(owner, "macos");
    expect(decodeJwt(node.accessToken).scp).toBe("node");
    expect(decodeJwt(owner.auth.accessToken).scp).toBeUndefined();

    // What vixi-node really calls.
    expect((await call("GET", "/v1/devices/payment-keys", node.headers)).statusCode).toBe(200);
    const ts = Math.floor(t.clock.now() / 1000);
    const fresh = await call("POST", "/v1/auth/refresh", {}, { deviceId: node.deviceId, refreshToken: node.refreshToken, ts, sig: node.key.sign(refreshSigningString(node.deviceId, ts)) });
    expect(fresh.statusCode).toBe(200);
    expect(decodeJwt(fresh.json().accessToken).scp).toBe("node");

    // Everything else is the owner's, not the computer's.
    for (const [m, url, body] of [
      ["GET", "/v1/me"], ["GET", "/v1/devices"], ["DELETE", "/v1/me"], ["POST", "/v1/me/password", { password: "another long password" }],
      ["POST", "/v1/nodes/pair/approve", { code: "ABCD-1234" }], ["GET", "/v1/nodes/pair/info?code=ABCD-1234"],
      ["DELETE", `/v1/devices/${other.deviceId}`], ["DELETE", `/v1/devices/${owner.auth.device.id}`], ["PATCH", `/v1/devices/${node.deviceId}`, { name: "x" }],
      ["POST", "/v1/auth/logout-all"], ["GET", "/v1/connections"], ["GET", "/v1/admin/users"], ["POST", "/v1/devices/payment-key", { publicKey: "x" }],
    ] as const) {
      const r = await call(m, url, node.headers, body);
      expect([m, url, r.statusCode, r.json().error?.code]).toEqual([m, url, 403, "device_scope"]);
    }
    // The other computer and the owner's session are untouched, and the owner keeps full access.
    expect((await call("GET", "/v1/devices/payment-keys", other.headers)).statusCode).toBe(200);
    expect((await call("GET", "/v1/devices", owner.headers)).statusCode).toBe(200);

    // The scope is read from the device row: a token for this device without the claim (issued before it existed) is scoped too.
    const legacy = await signAccess(t.ctx.env, owner.auth.user.id, node.deviceId, t.clock.now());
    expect((await call("GET", "/v1/me", { authorization: `Bearer ${legacy}` })).statusCode).toBe(403);
    expect((await call("GET", "/v1/devices/payment-keys", { authorization: `Bearer ${legacy}` })).statusCode).toBe(200);

    // `vixi-node logout` signs itself out.
    expect((await call("POST", "/v1/auth/logout", node.headers)).statusCode).toBeLessThan(300);
    expect((await call("GET", "/v1/devices/payment-keys", node.headers)).statusCode).toBe(401);
  });

  it("a browser extension may remove itself and nothing else; a platform-held runtime device stays unscoped", async () => {
    const owner = await signup(t);
    const ext = await pair(owner, "chrome");
    const [row] = await t.ctx.db.select().from(devices).where(eq(devices.id, ext.deviceId));
    expect(row!.platform).toBe("browser");
    expect(decodeJwt(ext.accessToken).scp).toBe("browser");
    expect((await call("GET", "/v1/me", ext.headers)).json().error.code).toBe("device_scope");
    expect((await call("DELETE", `/v1/devices/${owner.auth.device.id}`, ext.headers)).statusCode).toBe(403);
    expect((await call("DELETE", `/v1/devices/${ext.deviceId}`, ext.headers)).statusCode).toBeLessThan(300);
    expect((await call("POST", "/v1/auth/logout", ext.headers)).statusCode).toBe(401);
    // The revocation is in the durable set the edge loads on start.
    expect(Number(await t.ctx.redis.zscore(REVOKED_SET, ext.deviceId))).toBeGreaterThan(Date.now() + 50 * 60_000);

    const [held] = await t.ctx.db.insert(devices).values({ userId: owner.auth.user.id, name: "runtime", platform: "node", publicKey: "platform-held", createdAt: new Date() }).returning();
    const tok = await signAccess(t.ctx.env, owner.auth.user.id, held!.id, t.clock.now());
    expect(decodeJwt(tok).scp).toBeUndefined();
    expect((await call("GET", "/v1/me", { authorization: `Bearer ${tok}` })).statusCode).toBe(200);
  });
});

describe("requireAdmin", () => {
  it("needs the role, an address on ADMIN_EMAILS right now, and a verified inbox", async () => {
    const admin = await signup(t, { email: "boss@example.com" });
    expect((await call("GET", "/v1/admin/stats", admin.headers)).statusCode).toBe(200);

    // Role without a listed address (an old list, a direct DB edit): no.
    const ex = await signup(t);
    await t.ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, ex.auth.user.id));
    expect((await call("GET", "/v1/admin/stats", ex.headers)).statusCode).toBe(403);

    // Listed address whose inbox was never proven (password sign-up squatting the address): no, until it is verified.
    await t.ctx.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, admin.auth.user.id));
    expect((await call("GET", "/v1/admin/stats", admin.headers)).statusCode).toBe(403);
    await t.ctx.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, admin.auth.user.id));
    expect((await call("GET", "/v1/admin/stats", admin.headers)).statusCode).toBe(200);
  });
});

describe("client address", () => {
  it("is the hop the proxy appended, not a client-sent X-Forwarded-For entry", async () => {
    t.logs.length = 0;
    await t.app.inject({ method: "GET", url: "/v1/config", headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.9" } });
    const seen = t.logs.map((l) => JSON.parse(l)).find((l) => l.req?.url === "/v1/config")?.req.remoteAddress;
    expect(seen).toBe("203.0.113.9");
  });
});
