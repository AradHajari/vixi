// Multi-device fix batch (control side): node refresh-token recovery, pairing re-delivery / re-pair / names, exact online
// state from the edge's presence keys, removing a computer, push provider isolation + dedupe, "viewing" push suppression,
// Mac approval pushes and who an approval nudge really reached.
import { createECDH, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Its own Redis prefix: this file writes edge presence keys, which must not leak into other test files on the shared Redis.
const PREFIX = vi.hoisted(() => {
  const p = `mdtest${Math.random().toString(36).slice(2, 10)}`;
  process.env.REDIS_CHANNEL_PREFIX = p;
  return p;
});

import { refreshSigningString } from "@hermes/protocol";
import { chatSessions, devices, nodePairings, pushTokens } from "../src/db/schema";
import { EXPO_PUSH_URL, sendPushDetailed } from "../src/services/push";
import { devicesOnline, NODE_ONLINE_WINDOW_MS } from "../src/services/device-presence";
import { notifySessions } from "../src/services/sessions";
import { edgeHeaders, grantPlan, instanceToken, instHeaders, json, listen, makeApp, newKey, signup, type TestApp } from "./helpers";
import { redisKey } from "../src/lib/redis";

const vapid = createECDH("prime256v1"); vapid.generateKeys();
const ua = createECDH("prime256v1"); ua.generateKeys();
const WEB_ENDPOINT = "https://fcm.googleapis.com/fcm/send/md123";
const webSub = (n: number) => JSON.stringify({ endpoint: `${WEB_ENDPOINT}${n}`, keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } });
const EXPO = (n: number) => `ExponentPushToken[multidevice${String(n).padStart(6, "0")}]`;

/** What the fake providers answer next. */
const push = { expo: 200 as number, expoTicket: { status: "ok" } as Record<string, unknown>, web: 201 as number, expoCalls: [] as any[], webCalls: [] as string[] };
let t: TestApp;
beforeAll(async () => {
  t = await makeApp({
    env: { VAPID_PUBLIC_KEY: vapid.getPublicKey().toString("base64url"), VAPID_PRIVATE_KEY: vapid.getPrivateKey().toString("base64url") },
    fetch: async (url, init) => {
      if (url === EXPO_PUSH_URL) {
        const msgs = JSON.parse(String(init.body)) as any[];
        push.expoCalls.push(...msgs);
        return push.expo === 200 ? json(200, { data: msgs.map(() => push.expoTicket) }) : json(push.expo, { errors: [{ code: "INTERNAL" }] });
      }
      if (url.startsWith(WEB_ENDPOINT)) { push.webCalls.push(url); return new Response(null, { status: push.web }); }
      throw new Error(`unexpected ${url}`);
    },
  });
});
afterAll(async () => {
  const keys = await t.ctx.redis.keys(`${PREFIX}:*`);
  if (keys.length) await t.ctx.redis.del(...keys);
  await t?.close();
});

const until = async (f: () => boolean | Promise<boolean>, ms = 3000) => { const end = Date.now() + ms; while (!(await f())) { if (Date.now() > end) throw new Error("until: timeout"); await new Promise((r) => setTimeout(r, 20)); } };
type U = Awaited<ReturnType<typeof signup>>;
const refreshBody = (deviceId: string, refreshToken: string, key: ReturnType<typeof newKey>) => {
  const ts = Math.floor(t.clock.now() / 1000);
  return { deviceId, refreshToken, ts, sig: key.sign(refreshSigningString(deviceId, ts)) };
};
const refresh = (deviceId: string, token: string, key: ReturnType<typeof newKey>) => t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(deviceId, token, key) });
const pairStart = async (name: string, key = newKey(), os = "macos") => {
  const r = await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name, os, publicKey: key.publicKey } });
  expect(r.statusCode, r.body).toBe(200);
  return { ...(r.json() as { code: string; pairingId: string }), key };
};
const approve = (u: U, code: string) => t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } });
const poll = async (pairingId: string) => (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
/** Pairs a computer (or browser) for `u` and returns its tokens. */
async function pairNode(u: U, name = "MacBook Pro", key = newKey(), os = "macos") {
  const st = await pairStart(name, key, os);
  const ap = await approve(u, st.code);
  expect(ap.statusCode, ap.body).toBe(200);
  const p = await poll(st.pairingId);
  return { key, pairingId: st.pairingId, deviceId: p.deviceId as string, accessToken: p.accessToken as string, refreshToken: p.refreshToken as string, name: ap.json().name as string };
}
const deviceRow = async (id: string) => (await t.ctx.db.select().from(devices).where(eq(devices.id, id)))[0]!;
const setToken = async (u: U, deviceId: string, provider: "expo" | "webpush", token: string) => {
  const now = new Date(t.clock.now());
  await t.ctx.db.insert(pushTokens).values({ deviceId, userId: u.auth.user.id, provider, token, createdAt: now, updatedAt: now });
};
const resetPush = () => { push.expo = 200; push.expoTicket = { status: "ok" }; push.web = 201; push.expoCalls.length = 0; push.webCalls.length = 0; };

describe("refresh rotation on computers and browser extensions (item 8)", () => {
  it("a node presenting an already-rotated token within 10 minutes gets a new pair instead of being revoked", async () => {
    const u = await signup(t);
    const n = await pairNode(u);
    const r1 = await refresh(n.deviceId, n.refreshToken, n.key);
    expect(r1.statusCode, r1.body).toBe(200);
    // The node crashed before saving r1's tokens and comes back with the old one, after the 60 s race window.
    t.clock.advance(5 * 60_000);
    const again = await refresh(n.deviceId, n.refreshToken, n.key);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().refreshToken).not.toBe(r1.json().refreshToken);
    expect((await deviceRow(n.deviceId)).revokedAt).toBeNull();
    // A computer's token is scoped to the node routes (/v1/me is not one of them): a node route proves it works.
    expect((await t.app.inject({ method: "GET", url: "/v1/runner", headers: { authorization: `Bearer ${again.json().accessToken}` } })).statusCode).toBe(200);
    // The new pair rotates normally.
    expect((await refresh(n.deviceId, again.json().refreshToken, n.key)).statusCode).toBe(200);
    // Two processes inside the 60 s window: both get a pair too.
    const r3 = await refresh(n.deviceId, r1.json().refreshToken, n.key);
    expect(r3.statusCode).toBe(200);
    expect((await refresh(n.deviceId, r1.json().refreshToken, n.key)).statusCode).toBe(200);
  });

  it("still needs the device signature, and after 10 minutes reuse revokes the node as before", async () => {
    const u = await signup(t);
    const n = await pairNode(u);
    expect((await refresh(n.deviceId, n.refreshToken, n.key)).statusCode).toBe(200);
    t.clock.advance(2 * 60_000);
    expect((await refresh(n.deviceId, n.refreshToken, newKey())).statusCode).toBe(401); // a thief without the device key
    expect((await deviceRow(n.deviceId)).revokedAt).toBeNull();
    t.clock.advance(9 * 60_000);
    const late = await refresh(n.deviceId, n.refreshToken, n.key);
    expect(late.statusCode).toBe(401);
    expect(late.json().error.message).toMatch(/reuse detected/);
    expect((await deviceRow(n.deviceId)).revokedReason).toBe("refresh_token_reuse");
  });

  it("app devices are unchanged: 401 inside the race window, revoked after it", async () => {
    const s = await signup(t);
    expect((await refresh(s.auth.device.id, s.auth.refreshToken, s.key)).statusCode).toBe(200);
    const race = await refresh(s.auth.device.id, s.auth.refreshToken, s.key);
    expect(race.statusCode).toBe(401);
    expect((await deviceRow(s.auth.device.id)).revokedAt).toBeNull();
    t.clock.advance(61_000);
    expect((await refresh(s.auth.device.id, s.auth.refreshToken, s.key)).statusCode).toBe(401);
    expect((await deviceRow(s.auth.device.id)).revokedReason).toBe("refresh_token_reuse");
  });
});

describe("pairing (items 9 and 14)", () => {
  it("9a: the same pairingId gets a fresh token pair again for 2 minutes after the first delivery, then none", async () => {
    const u = await signup(t);
    const st = await pairStart("Studio Mac");
    expect((await approve(u, st.code)).statusCode).toBe(200);
    const first = await poll(st.pairingId);
    expect(first.accessToken).toBeTruthy();
    t.clock.advance(60_000); // the response was lost; the node polls again
    const second = await poll(st.pairingId);
    expect(second).toMatchObject({ state: "approved", deviceId: first.deviceId });
    expect(second.refreshToken).toBeTruthy();
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect((await t.app.inject({ method: "GET", url: "/v1/runner", headers: { authorization: `Bearer ${second.accessToken}` } })).statusCode).toBe(200);
    expect((await refresh(first.deviceId, second.refreshToken, st.key)).statusCode).toBe(200);
    expect((await t.ctx.db.select().from(devices).where(and(eq(devices.userId, u.auth.user.id), eq(devices.platform, "node")))).length).toBe(1);
    t.clock.advance(61_000);
    const late = await poll(st.pairingId);
    expect(late).toEqual({ state: "approved", deviceId: first.deviceId });
  });

  it("9a: no re-delivery once the device was removed", async () => {
    const u = await signup(t);
    const n = await pairNode(u, "Gone Mac");
    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${n.deviceId}`, headers: u.headers })).statusCode).toBe(204);
    expect((await poll(n.pairingId)).accessToken).toBeUndefined();
  });

  it("9b: pairing the same machine again (same device key) reuses its row and does not count as a second computer", async () => {
    const u = await signup(t); // Free: one computer
    const key = newKey();
    const a = await pairNode(u, "Work Mac", key);
    await t.app.inject({ method: "PATCH", url: `/v1/devices/${a.deviceId}`, headers: u.headers, payload: { name: "Desk" } });
    const st = await pairStart("Work Mac", key);
    const info = await t.app.inject({ method: "GET", url: `/v1/nodes/pair/info?code=${st.code}`, headers: u.headers });
    expect(info.json().limit).toBeNull();
    const ap = await approve(u, st.code);
    expect(ap.statusCode, ap.body).toBe(200);
    expect(ap.json()).toEqual({ deviceId: a.deviceId, name: "Desk" }); // the person's own name for it is kept
    const p = await poll(st.pairingId);
    expect(p.deviceId).toBe(a.deviceId);
    expect((await refresh(a.deviceId, p.refreshToken, key)).statusCode).toBe(200);
    const nodes = await t.ctx.db.select().from(devices).where(and(eq(devices.userId, u.auth.user.id), eq(devices.platform, "node")));
    expect(nodes.map((d) => d.id)).toEqual([a.deviceId]);
    // A different machine is still a second computer on Free.
    const other = await pairStart("Other Mac");
    expect((await approve(u, other.code)).json().error.code).toBe("upgrade_required");
    // A removed computer's key pairs as a new row.
    await t.app.inject({ method: "DELETE", url: `/v1/devices/${a.deviceId}`, headers: u.headers });
    const back = await pairNode(u, "Work Mac", key);
    expect(back.deviceId).not.toBe(a.deviceId);
  });

  it("9c: pair/start purges pairings older than a day", async () => {
    const old = new Date(t.clock.now() - 2 * 86_400_000);
    const [row] = await t.ctx.db.insert(nodePairings).values({ code: "OLD2-OLD2", name: "x", os: "macos", publicKey: newKey().publicKey, expiresAt: old, createdAt: old }).returning();
    const fresh = await pairStart("Fresh");
    expect(await t.ctx.db.select().from(nodePairings).where(eq(nodePairings.id, row!.id))).toHaveLength(0);
    expect(await t.ctx.db.select().from(nodePairings).where(eq(nodePairings.id, fresh.pairingId))).toHaveLength(1);
  });

  it("14: a new pairing with a taken name gets a number; a rename to a taken name is refused with 409 name_taken", async () => {
    const u = await signup(t);
    await grantPlan(t, u.auth.user.id, "pro");
    const a = await pairNode(u, "MacBook Pro");
    const b = await pairNode(u, "MacBook Pro");
    const c = await pairNode(u, "macbook pro");
    expect([a.name, b.name, c.name]).toEqual(["MacBook Pro", "MacBook Pro 2", "macbook pro 3"]);
    expect((await deviceRow(b.deviceId)).name).toBe("MacBook Pro 2");
    const rename = (id: string, name: string) => t.app.inject({ method: "PATCH", url: `/v1/devices/${id}`, headers: u.headers, payload: { name } });
    const taken = await rename(b.deviceId, " macbook PRO ");
    expect(taken.statusCode).toBe(409);
    expect(taken.json().error.code).toBe("name_taken");
    expect((await deviceRow(b.deviceId)).name).toBe("MacBook Pro 2");
    expect((await rename(b.deviceId, "MacBook Pro 2")).statusCode).toBe(200); // its own name
    expect((await rename(b.deviceId, "Studio")).statusCode).toBe(200);
    // A removed computer's name is free again.
    await t.app.inject({ method: "DELETE", url: `/v1/devices/${a.deviceId}`, headers: u.headers });
    expect((await rename(b.deviceId, "MacBook Pro")).statusCode).toBe(200);
  });

  it("14: the computer is not numbered after the desktop app's own sign-in device of the same host", async () => {
    const u = await signup(t);
    // The desktop app signs in as a device named after the host...
    expect((await t.app.inject({ method: "PATCH", url: `/v1/devices/${u.auth.device.id}`, headers: u.headers, payload: { name: "STUDIO-HOST" } })).statusCode).toBe(200);
    // ...and then pairs that same machine as the computer: it keeps the plain host name.
    const n = await pairNode(u, "STUDIO-HOST");
    expect(n.name).toBe("STUDIO-HOST");
    // Renaming the computer to the sign-in device name is allowed (different groups).
    expect((await t.app.inject({ method: "PATCH", url: `/v1/devices/${n.deviceId}`, headers: u.headers, payload: { name: "STUDIO-HOST" } })).statusCode).toBe(200);
  });
});

describe("online state from the edge's presence keys (item 10)", () => {
  const fakeCtx = (mget: (...keys: string[]) => Promise<Array<string | null>>) => ({ redis: { mget } as any, clock: t.clock, log: { warn() {} } as any });
  const rows = () => [
    { id: "aaaaaaaa-0000-4000-8000-000000000001", lastSeenAt: new Date(t.clock.now() - 60_000) },
    { id: "aaaaaaaa-0000-4000-8000-000000000002", lastSeenAt: new Date(t.clock.now() - NODE_ONLINE_WINDOW_MS - 1000) },
    { id: "aaaaaaaa-0000-4000-8000-000000000003", lastSeenAt: null },
  ];
  it("trusts the keys while the edge marker exists; falls back to last_seen without it or when Redis fails", async () => {
    const asked: string[][] = [];
    const withMarker = await devicesOnline(fakeCtx(async (...k) => { asked.push(k); return ["2026-01-01T00:00:00Z", null, "2026-01-01T00:00:00Z", null]; }), rows());
    expect(asked[0]).toEqual([`${PREFIX}:online:_edge`, ...rows().map((r) => `${PREFIX}:online:${r.id}`)]);
    expect([...withMarker.values()]).toEqual([false, true, false]); // seen a minute ago but its socket is gone; stale last_seen but connected
    const noMarker = await devicesOnline(fakeCtx(async () => [null, null, "x", null]), rows());
    expect([...noMarker.values()]).toEqual([true, false, false]);
    const broken = await devicesOnline(fakeCtx(async () => { throw new Error("redis down"); }), rows());
    expect([...broken.values()]).toEqual([true, false, false]);
    expect((await devicesOnline(fakeCtx(async () => { throw new Error("never"); }), [])).size).toBe(0);
  });

  it("sessions list: origin.online and device.online follow the key at once", async () => {
    const u = await signup(t);
    const n = await pairNode(u, "Online Mac");
    const h = instHeaders(instanceToken(t, u.auth.user.id));
    const origin = { kind: "node", deviceId: n.deviceId, name: "Online Mac", os: "macos" };
    await t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: h, payload: { sessions: [{ id: "on_1", title: "T", origin, runState: "idle", lastSeq: 1, lastActive: t.clock.now(), devices: [{ deviceId: n.deviceId, state: "connected", isDefault: true, lastUsedAt: null }] }] } });
    const list = async () => (await t.app.inject({ method: "GET", url: "/v1/sessions", headers: u.headers })).json().sessions.find((s: { id: string }) => s.id === "on_1");
    await t.ctx.db.update(devices).set({ lastSeenAt: new Date(t.clock.now()) }).where(eq(devices.id, n.deviceId));
    expect((await list()).origin.online).toBe(true); // no edge marker: last_seen window
    await t.ctx.redis.set(`${PREFIX}:online:_edge`, "x", "EX", 60);
    try {
      const off = await list();
      expect([off.origin.online, off.devices[0].online]).toEqual([false, false]);
      await t.ctx.redis.set(`${PREFIX}:online:${n.deviceId}`, "x", "EX", 60);
      const on = await list();
      expect([on.origin.online, on.devices[0].online]).toEqual([true, true]);
    } finally { await t.ctx.redis.del(`${PREFIX}:online:_edge`, `${PREFIX}:online:${n.deviceId}`); }
  });
});

describe("removing a computer (item 11)", () => {
  it("drops it from every chat in one go, the instance cannot re-add it, and its chats land in the cloud bucket", async () => {
    const u = await signup(t);
    await grantPlan(t, u.auth.user.id, "pro");
    const mac = await pairNode(u, "Mac A");
    const pc = await pairNode(u, "PC B", newKey(), "windows");
    const h = instHeaders(instanceToken(t, u.auth.user.id));
    const now = t.clock.now();
    const dev = (id: string, isDefault = true) => ({ deviceId: id, state: "connected", isDefault, lastUsedAt: null });
    const cloud = { kind: "cloud", deviceId: null, name: "Vixi cloud", os: "web" };
    const report = (sessions: unknown[]) => t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: h, payload: { sessions } });
    const unknown = "9f8e7d6c-1111-4222-8333-444455556666";
    const r = await report([
      { id: "rm_only", title: "Only mac", origin: cloud, runState: "idle", lastSeq: 1, lastActive: now - 4000, devices: [dev(mac.deviceId)] },
      { id: "rm_both", title: "Both", origin: cloud, runState: "idle", lastSeq: 1, lastActive: now - 3000, devices: [dev(mac.deviceId), dev(pc.deviceId, false), dev(unknown, false)] },
      { id: "rm_origin", title: "Started on mac", origin: { kind: "node", deviceId: mac.deviceId, name: "Mac A", os: "macos" }, runState: "idle", lastSeq: 1, lastActive: now - 2000 },
      { id: "rm_none", title: "Cloud", origin: cloud, runState: "idle", lastSeq: 1, lastActive: now - 1000 },
    ]);
    expect(r.statusCode, r.body).toBe(200);
    const stored = async (id: string) => (await t.ctx.db.select().from(chatSessions).where(and(eq(chatSessions.userId, u.auth.user.id), eq(chatSessions.id, id))))[0]!;
    // A device id the user does not have is never stored.
    expect((await stored("rm_both")).deviceIds.sort()).toEqual([mac.deviceId, pc.deviceId].sort());
    const ids = async (q: string) => (await t.app.inject({ method: "GET", url: `/v1/sessions${q}`, headers: u.headers })).json().sessions.map((s: { id: string }) => s.id).sort();
    expect(await ids("?device=cloud")).toEqual(["rm_none"]);

    const heard = await listen([`${PREFIX}:user:${u.auth.user.id}`]);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${mac.deviceId}`, headers: u.headers })).statusCode).toBe(204);
    await heard.waitFor((m) => m.message.includes("rm_origin") && m.message.includes("session.activity"));
    heard.close();
    expect((await stored("rm_only")).devices).toEqual([]);
    expect((await stored("rm_only")).deviceIds).toEqual([]);
    expect((await stored("rm_both")).devices.map((d) => d.deviceId)).toEqual([pc.deviceId]);
    expect((await stored("rm_both")).deviceIds).toEqual([pc.deviceId]);
    expect(await ids("?device=cloud")).toEqual(["rm_none", "rm_only", "rm_origin"]);
    expect(await ids(`?device=${pc.deviceId}`)).toEqual(["rm_both"]);

    // The instance still lists the removed computer in its next report: it is not stored again.
    await report([{ id: "rm_only", title: "Only mac", origin: cloud, runState: "running", runId: "run_x", lastSeq: 2, lastActive: now + 1000, devices: [dev(mac.deviceId)] }]);
    expect((await stored("rm_only")).runState).toBe("running");
    expect((await stored("rm_only")).deviceIds).toEqual([]);
    expect(await ids("?device=cloud")).toEqual(["rm_none", "rm_only", "rm_origin"]);
  });
});

describe("push (items 12 and 13)", () => {
  it("12: a failing provider does not stop the others, and a dead Expo token is removed", async () => {
    const u = await signup(t);
    const second = await pairNode(u, "Push browser", newKey(), "chrome");
    await setToken(u, u.auth.device.id, "expo", EXPO(1));
    await setToken(u, second.deviceId, "webpush", webSub(1));
    resetPush(); push.expo = 503;
    const m = { userId: u.auth.user.id, title: "Vixi AI", body: "hi", url: "/app", kind: "session_done" };
    expect(await sendPushDetailed(t.ctx, m)).toEqual({ tokens: 2, accepted: 1 }); // Expo is down; web push still went
    expect(push.webCalls).toHaveLength(1);
    resetPush(); push.expoTicket = { status: "error", details: { error: "DeviceNotRegistered" } };
    expect(await sendPushDetailed(t.ctx, m)).toEqual({ tokens: 2, accepted: 1 });
    expect((await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id))).map((r) => r.provider)).toEqual(["webpush"]);
    resetPush(); push.web = 410;
    expect(await sendPushDetailed(t.ctx, m)).toEqual({ tokens: 1, accepted: 0 });
    expect(await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.userId, u.auth.user.id))).toHaveLength(0);
  });

  it("12: the dedupe key is kept only when a provider accepted the notice (or there was nobody to tell)", async () => {
    const u = await signup(t);
    await setToken(u, u.auth.device.id, "expo", EXPO(2));
    const notice = (runId: string) => [{ kind: "session_done" as const, sessionId: "dd_1", runId, title: "Trip", failed: false }];
    resetPush(); push.expo = 500;
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("run_1"))).toBe(0);
    resetPush();
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("run_1"))).toBe(1); // the outage did not swallow it
    expect(push.expoCalls[0]).toMatchObject({ to: EXPO(2), body: "A chat is done" });   // chat titles stay off the lock screen
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("run_1"))).toBe(0); // sent once
    expect(push.expoCalls).toHaveLength(1);
    // No tokens at all: the key is kept (nothing to retry).
    const quiet = await signup(t);
    expect(await notifySessions(t.ctx, quiet.auth.user.id, notice("run_9"))).toBe(0);
    expect(await t.ctx.redis.get(redisKey("session-notice", quiet.auth.user.id, "dd_1", "run_9", "session_done"))).toBe("1");
  });

  it("13: no push for a chat that is on screen on one of the person's devices; the seen beat does not clear it", async () => {
    const u = await signup(t);
    await setToken(u, u.auth.device.id, "expo", EXPO(3));
    const seen = (body: object) => t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: u.auth.user.id, deviceId: u.auth.device.id, ...body } });
    const notice = (sessionId: string, kind: "session_done" | "session_input" = "session_done") => [{ kind, sessionId, runId: "run_1", title: "Plan", failed: false }];
    expect((await seen({ foreground: true, viewing: "vw_1" })).statusCode).toBe(204);
    expect(await t.ctx.redis.ttl(`${PREFIX}:viewing:${u.auth.user.id}:${u.auth.device.id}`)).toBeGreaterThan(80);
    resetPush();
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("vw_1"))).toBe(0);
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("vw_2"))).toBe(1); // another chat still notifies
    expect((await seen({ foreground: false })).statusCode).toBe(204); // the edge's own beat: no `viewing` field
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("vw_1"))).toBe(0);
    expect(push.expoCalls).toHaveLength(1);
    // Leaving the chat (or the app going to the background) ends it; the skipped notice was not marked as sent.
    expect((await seen({ foreground: true, viewing: null })).statusCode).toBe(204);
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("vw_1"))).toBe(1);
    await seen({ foreground: true, viewing: "vw_3" });
    await seen({ foreground: false, viewing: null });
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("vw_3"))).toBe(1);
    // Another user watching a chat with the same id changes nothing.
    const other = await signup(t);
    await t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: other.auth.user.id, deviceId: other.auth.device.id, foreground: true, viewing: "vw_4" } });
    expect(await notifySessions(t.ctx, u.auth.user.id, notice("vw_4"))).toBe(1);
  });

  it("13: a Mac approval request is pushed like needs-your-input, once, and not while its chat is on screen", async () => {
    const u = await signup(t);
    await setToken(u, u.auth.device.id, "expo", EXPO(4));
    const h = instHeaders(instanceToken(t, u.auth.user.id));
    const nudge = (body: object) => t.app.inject({ method: "POST", url: "/internal/instance/events", headers: h, payload: { kind: "node_approval", body } });
    resetPush();
    expect((await nudge({ pending: 0 })).statusCode).toBe(200);
    expect((await nudge({ pending: 1 })).statusCode).toBe(200);
    await until(() => push.expoCalls.length === 1);
    expect(push.expoCalls[0]).toMatchObject({ to: EXPO(4), priority: "high", channelId: "approvals", data: { kind: "node_approval", url: "/app", pending: 1 } });
    await nudge({ pending: 2 }); // the same minute, no call id: not a second buzz
    await new Promise((r) => setTimeout(r, 150));
    expect(push.expoCalls).toHaveLength(1);
    // With chat + call ids (contract E): one push per call, none while that chat is being watched.
    await nudge({ pending: 1, sessionId: "ap_1", callId: "call_1" });
    await until(() => push.expoCalls.length === 2);
    expect(push.expoCalls[1].data).toMatchObject({ kind: "node_approval", url: "/app?s=ap_1", sessionId: "ap_1", callId: "call_1" });
    await nudge({ pending: 1, sessionId: "ap_1", callId: "call_1" });
    await t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: u.auth.user.id, deviceId: u.auth.device.id, foreground: true, viewing: "ap_1" } });
    await nudge({ pending: 1, sessionId: "ap_1", callId: "call_2" });
    await new Promise((r) => setTimeout(r, 150));
    expect(push.expoCalls).toHaveLength(2);
  });
});

describe("who an approval nudge reached (item 5)", () => {
  it("counts the person's own app devices with a live socket, never computers or browser extensions", async () => {
    const u = await signup(t);
    const node = await pairNode(u, "Asking Mac");
    const h = instHeaders(instanceToken(t, u.auth.user.id));
    const nudge = async () => (await t.app.inject({ method: "POST", url: "/internal/instance/events", headers: h, payload: { kind: "node_approval", body: { pending: 0 } } })).json().sockets;
    const marker = `${PREFIX}:online:_edge`;
    expect(await nudge()).toBe(0); // no edge holds a socket for the user
    const edge = await listen([`${PREFIX}:user:${u.auth.user.id}`]); // "the edge": subscribed because the asking Mac is connected
    try {
      await t.ctx.redis.set(marker, "x", "EX", 60);
      await t.ctx.redis.set(`${PREFIX}:online:${node.deviceId}`, "x", "EX", 60);
      expect(await nudge()).toBe(0); // only the asking computer is connected: nobody can see it
      await t.ctx.redis.set(`${PREFIX}:online:${u.auth.device.id}`, "x", "EX", 60);
      expect(await nudge()).toBe(1); // the phone is connected
      // An older edge (no presence keys): recently seen app devices count, the computer still does not.
      await t.ctx.redis.del(marker);
      await t.ctx.db.update(devices).set({ lastSeenAt: new Date(t.clock.now()) }).where(eq(devices.userId, u.auth.user.id));
      expect(await nudge()).toBe(1);
      await t.ctx.db.update(devices).set({ lastSeenAt: new Date(t.clock.now() - NODE_ONLINE_WINDOW_MS - 1000) }).where(eq(devices.id, u.auth.device.id));
      expect(await nudge()).toBe(0);
    } finally { edge.close(); await t.ctx.redis.del(marker); }
  });
});

describe("migration journal (item 16)", () => {
  it("the last entry has the largest `when`, so the next migration sorts after everything applied", () => {
    const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as { entries: Array<{ idx: number; when: number; tag: string }> };
    const last = journal.entries[journal.entries.length - 1]!;
    const max = journal.entries.reduce((a, e) => (e.when > a.when ? e : a));
    expect(`${last.tag} @ ${last.when}`).toBe(`${max.tag} @ ${max.when}`);
    expect(journal.entries.filter((e) => e.when === last.when)).toHaveLength(1);
  });
});
