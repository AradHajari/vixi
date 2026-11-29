// W3.8 admin API, node pairing, audit.
import { refreshSigningString } from "@hermes/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { edgeHeaders, instanceToken, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { ADMIN_EMAILS: "alex@example.com" } }); });
afterAll(async () => { await t?.close(); });

describe("admin API", () => {
  it("requires role=admin", async () => {
    const u = await signup(t);
    for (const url of ["/v1/admin/users", "/v1/admin/instances", "/v1/admin/stats", "/v1/admin/alerts"]) {
      expect((await t.app.inject({ method: "GET", url, headers: u.headers })).statusCode).toBe(403);
      expect((await t.app.inject({ method: "GET", url })).statusCode).toBe(401);
    }
  });

  it("users, instances, wake/sleep/restart, logs, stats, alerts", async () => {
    const admin = await signup(t, { email: "alex@example.com" });
    const u = await signup(t);
    await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: instanceToken(t, u.auth.user.id) } });
    const users = (await t.app.inject({ method: "GET", url: "/v1/admin/users", headers: admin.headers })).json();
    expect(users.find((x: { id: string }) => x.id === u.auth.user.id)).toMatchObject({ email: u.email, role: "user", devices: 1, instance: { status: "running" } });
    // TST-ADM-003: users beyond the first page are reachable (server-side search, limit/offset)
    const found = (await t.app.inject({ method: "GET", url: `/v1/admin/users?q=${encodeURIComponent(u.email.slice(0, 12).toUpperCase())}&limit=1`, headers: admin.headers })).json();
    expect(found).toHaveLength(1);
    expect(found[0].email).toContain(u.email.slice(0, 12).toLowerCase());
    expect((await t.app.inject({ method: "GET", url: "/v1/admin/users?limit=1&offset=1", headers: admin.headers })).json()).toHaveLength(1);
    expect((await t.app.inject({ method: "GET", url: "/v1/admin/users?limit=0", headers: admin.headers })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "GET", url: "/v1/admin/alerts?limit=5&offset=0", headers: admin.headers })).statusCode).toBe(200);
    const inst = (await t.app.inject({ method: "GET", url: "/v1/admin/instances", headers: admin.headers })).json();
    expect(inst.find((x: { userId: string }) => x.userId === u.auth.user.id)).toMatchObject({ status: "running", email: u.email });

    const slept = await t.app.inject({ method: "POST", url: `/v1/admin/instances/${u.auth.user.id}/sleep`, headers: admin.headers, payload: {} });
    expect(slept.json().status).toBe("draining");
    for (let i = 0; i < 100; i++) {
      const row = (await t.app.inject({ method: "GET", url: "/v1/admin/instances", headers: admin.headers })).json().find((x: { userId: string }) => x.userId === u.auth.user.id);
      if (row.status === "asleep") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const woke = await t.app.inject({ method: "POST", url: `/v1/admin/instances/${u.auth.user.id}/wake`, headers: admin.headers, payload: {} });
    expect(woke.json().status).toBe("waking");
    const restarted = await t.app.inject({ method: "POST", url: `/v1/admin/instances/${u.auth.user.id}/restart`, headers: admin.headers, payload: {} });
    expect(restarted.json().status).toBe("waking");
    expect((await t.app.inject({ method: "POST", url: `/v1/admin/instances/${u.auth.user.id}/explode`, headers: admin.headers, payload: {} })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: `/v1/admin/instances/00000000-0000-0000-0000-000000000000/wake`, headers: admin.headers, payload: {} })).statusCode).toBe(404);

    const logs = (await t.app.inject({ method: "GET", url: `/v1/admin/instances/${u.auth.user.id}/logs?tail=2`, headers: admin.headers })).json();
    expect(logs.lines).toEqual(["stopped", "started"]);

    const statsRes = await t.app.inject({ method: "GET", url: "/v1/admin/stats", headers: admin.headers });
    expect(statsRes.statusCode, statsRes.body).toBe(200);
    const stats = statsRes.json();
    expect(stats.users).toBeGreaterThanOrEqual(2);
    expect(stats.awake).toBeGreaterThanOrEqual(1);
    expect(stats.costs).toMatchObject({ hourlyPerInstance: 0.01 });

    t.driver.failNext = "start";
    await t.app.inject({ method: "POST", url: `/v1/admin/instances/${u.auth.user.id}/restart`, headers: admin.headers, payload: {} });
    const alerts = (await t.app.inject({ method: "GET", url: "/v1/admin/alerts", headers: admin.headers })).json();
    expect(alerts[0]).toMatchObject({ kind: "instance_wake_failed", userId: u.auth.user.id });

    const audit = (await t.app.inject({ method: "GET", url: "/v1/audit", headers: u.headers })).json();
    expect(audit.map((a: { action: string }) => a.action)).toEqual(expect.arrayContaining(["admin.instance.sleep", "admin.instance.wake", "user.signup", "auth.login"]));
  });
});

describe("node pairing", () => {
  it("TST-crit-multidevice-w3-007: control and bidi characters never reach the consent page's name", async () => {
    const start = (name: string) => t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name, os: "macos", publicKey: newKey().publicKey } });
    const u = await signup(t);
    const r = await start("Alex‮'s​ Mac\u0007\n");
    expect(r.statusCode, r.body).toBe(200);
    const info = await t.app.inject({ method: "GET", url: `/v1/nodes/pair/info?code=${r.json().code}`, headers: u.headers });
    expect(info.json().name).toBe("Alex's Mac");
    expect((await start("‮‭")).statusCode).toBe(400);
  });

  it("TST-API-007: approve is rate-limited so codes can't be guessed in bulk", async () => {
    const t2 = await makeApp();
    try {
      const u = await signup(t2);
      const codes: number[] = [];
      for (let i = 0; i < 24; i++) codes.push((await t2.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code: "ZZZZ-9999" } })).statusCode);
      expect(codes.slice(0, 20).every((c) => c === 404)).toBe(true);
      expect(codes.slice(20).every((c) => c === 429)).toBe(true);
    } finally { await t2.close(); }
  });

  it("start → approve (auth) → poll delivers tokens; node device can refresh", async () => {
    const u = await signup(t);
    const nodeKey = newKey();
    const st = await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: "Alex's MacBook", os: "macos", publicKey: nodeKey.publicKey } });
    const { code, pairingId, expiresIn } = st.json();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(expiresIn).toBe(600);
    expect((await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json()).toEqual({ state: "pending" });
    expect((await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", payload: { code } })).statusCode).toBe(401);
    const ap = await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code: code.replace("-", "").toLowerCase() } });
    expect(ap.json()).toMatchObject({ name: "Alex's MacBook" });
    expect((await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } })).statusCode).toBe(404);
    const p = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
    expect(p).toMatchObject({ state: "approved", deviceId: ap.json().deviceId });
    expect(p.accessToken).toBeTruthy();
    expect(p.refreshToken).toBeTruthy();
    // A lost poll response: the same pairingId gets a fresh pair for 2 minutes (test/multi-device.test.ts), then none.
    const again = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
    expect(again.accessToken).toBeTruthy();
    t.clock.advance(121_000);
    const late = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
    expect(late).toEqual({ state: "approved", deviceId: p.deviceId });
    // A computer's token is scoped to what the node calls (test/device-scope.test.ts): it is not an account session.
    const me = await t.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${p.accessToken}` } });
    expect([me.statusCode, me.json().error.code]).toEqual([403, "device_scope"]);
    expect((await t.app.inject({ method: "GET", url: "/v1/devices/payment-keys", headers: { authorization: `Bearer ${p.accessToken}` } })).statusCode).toBe(200);
    const ts = Math.floor(t.clock.now() / 1000);
    const rf = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { deviceId: p.deviceId, refreshToken: p.refreshToken, ts, sig: nodeKey.sign(refreshSigningString(p.deviceId, ts)) } });
    expect(rf.statusCode).toBe(200);
    const devices = (await t.app.inject({ method: "GET", url: "/v1/devices", headers: u.headers })).json();
    expect(devices.find((d: { id: string }) => d.id === p.deviceId)).toMatchObject({ platform: "node", os: "macos" });
    const comp = (await t.app.inject({ method: "GET", url: "/v1/connections", headers: u.headers })).json().find((c: { id: string }) => c.id === "computers");
    expect(comp).toMatchObject({ state: "connected", account: "Alex's MacBook" });
  });

  it("codes expire after 10 minutes", async () => {
    const u = await signup(t);
    const { code, pairingId } = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: "PC", os: "windows", publicKey: newKey().publicKey } })).json();
    t.clock.advance(11 * 60_000);
    const fresh = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: u.email, password: "correct horse battery", device: { name: "p", platform: "ios", publicKey: u.key.publicKey } } });
    expect((await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: { authorization: `Bearer ${fresh.json().accessToken}` }, payload: { code } })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json()).toEqual({ state: "expired" });
    expect((await t.app.inject({ method: "GET", url: `/v1/nodes/pair/info?code=${code}`, headers: { authorization: `Bearer ${fresh.json().accessToken}` } })).statusCode).toBe(404);
  });

  it("computers keep platform node and record their os", async () => {
    const u = await signup(t);
    const { code } = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: "Linux box", os: "linux", publicKey: newKey().publicKey } })).json();
    const info = await t.app.inject({ method: "GET", url: `/v1/nodes/pair/info?code=${code}`, headers: u.headers });
    expect(info.json()).toMatchObject({ name: "Linux box", os: "linux", platform: "node" });
    const ap = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } })).json();
    const d = (await t.app.inject({ method: "GET", url: "/v1/devices", headers: u.headers })).json().find((x: { id: string }) => x.id === ap.deviceId);
    expect(d).toMatchObject({ platform: "node", os: "linux" });
    const conns = (await t.app.inject({ method: "GET", url: "/v1/connections", headers: u.headers })).json() as Array<{ id: string; state: string }>;
    expect(conns.find((c) => c.id === "chrome")!.state).toBe("not_connected");
  });
});

describe("browser pairing (docs/BROWSER.md)", () => {
  const start = (name: string, os: string, publicKey = newKey().publicKey) =>
    t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name, os, publicKey } }).then((r) => r.json() as { code: string; pairingId: string });
  const conn = async (h: Record<string, string>, id: string) =>
    ((await t.app.inject({ method: "GET", url: "/v1/connections", headers: h })).json() as Array<{ id: string; state: string; account: string | null; kind: string }>).find((c) => c.id === id)!;

  it("pair info names the pending code (auth required, no tokens), then 404 once used", async () => {
    const u = await signup(t);
    const { code } = await start("Chrome on MacBook", "chrome");
    expect((await t.app.inject({ method: "GET", url: `/v1/nodes/pair/info?code=${code}` })).statusCode).toBe(401);
    const info = await t.app.inject({ method: "GET", url: `/v1/nodes/pair/info?code=${code.replace("-", "").toLowerCase()}`, headers: u.headers });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toEqual({ name: "Chrome on MacBook", os: "chrome", expiresIn: 600, platform: "browser", limit: null, requester: { ip: expect.any(String), agent: expect.any(String) } });
    expect((await t.app.inject({ method: "GET", url: "/v1/nodes/pair/info?code=nope", headers: u.headers })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "GET", url: "/v1/nodes/pair/info?code=ZZZZ-ZZZZ", headers: u.headers })).statusCode).toBe(404);
    await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } });
    expect((await t.app.inject({ method: "GET", url: `/v1/nodes/pair/info?code=${code}`, headers: u.headers })).statusCode).toBe(404);
  });

  it("chrome pairs as platform browser: chrome connected (computers not), refresh works, disconnect revokes", async () => {
    const u = await signup(t);
    expect(await conn(u.headers, "chrome")).toMatchObject({ kind: "extension", state: "not_connected", account: null });
    const key = newKey();
    const { code, pairingId } = await start("Chrome on MacBook", "chrome", key.publicKey);
    const ap = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } })).json();
    const p = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
    expect(p).toMatchObject({ state: "approved", deviceId: ap.deviceId });
    const d = (await t.app.inject({ method: "GET", url: "/v1/devices", headers: u.headers })).json().find((x: { id: string }) => x.id === ap.deviceId);
    expect(d).toMatchObject({ platform: "browser", os: "chrome", name: "Chrome on MacBook" });
    expect(await conn(u.headers, "chrome")).toMatchObject({ state: "connected", account: "Chrome on MacBook" });
    expect((await conn(u.headers, "computers")).state).toBe("not_connected");
    expect((await conn(u.headers, "safari")).state).toBe("not_connected");
    const ts = Math.floor(t.clock.now() / 1000);
    const rf = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { deviceId: p.deviceId, refreshToken: p.refreshToken, ts, sig: key.sign(refreshSigningString(p.deviceId, ts)) } });
    expect(rf.statusCode).toBe(200);
    // The browser's token is scoped like a computer's: valid, but not an account session.
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${rf.json().accessToken}` } })).json().error.code).toBe("device_scope");

    expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/chrome", headers: u.headers })).statusCode).toBe(204);
    expect((await conn(u.headers, "chrome")).state).toBe("not_connected");
    const ts2 = Math.floor(t.clock.now() / 1000);
    const rf2 = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { deviceId: p.deviceId, refreshToken: rf.json().refreshToken, ts: ts2, sig: key.sign(refreshSigningString(p.deviceId, ts2)) } });
    expect(rf2.statusCode).toBe(401);
  });

  it("edge/brave count as chrome; safari os counts as safari; revoking the device disconnects", async () => {
    const u = await signup(t);
    for (const [name, os] of [["Edge", "edge"], ["Brave", "Brave"]] as const) {
      const { code } = await start(name, os);
      await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } });
    }
    expect(await conn(u.headers, "chrome")).toMatchObject({ state: "connected", account: expect.stringContaining("Edge") });
    const { code } = await start("Safari", "safari");
    const ap = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } })).json();
    expect(await conn(u.headers, "safari")).toMatchObject({ state: "connected", account: "Safari" });
    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${ap.deviceId}`, headers: u.headers })).statusCode).toBe(204);
    expect((await conn(u.headers, "safari")).state).toBe("not_connected");
    expect((await conn(u.headers, "chrome")).state).toBe("connected");
  });

  it("start for auth extension returns install steps", async () => {
    const u = await signup(t);
    const c = (await t.app.inject({ method: "POST", url: "/v1/connections/chrome/start", headers: u.headers, payload: {} })).json();
    expect(c).toMatchObject({ kind: "extension", browser: "chrome", installUrl: "https://www.test/downloads#chrome" });
    expect(c.steps.length).toBeGreaterThanOrEqual(3);
    const s = (await t.app.inject({ method: "POST", url: "/v1/connections/safari/start", headers: u.headers, payload: {} })).json();
    expect(s).toMatchObject({ kind: "extension", browser: "safari", installUrl: "https://www.test/downloads#safari" });
    expect(s.steps.join(" ")).toContain("https://www.test/downloads");
    expect(s.steps.join(" ")).not.toMatch(/(hermes|vixi)-node|curl/);
  });
});
