// Chat notification settings (docs/NOTIFICATIONS.md): the pure rules, the API, and the pushes they gate.
import { applyNotifyPatch, DEFAULT_NOTIFY_PREFS, notifyAllowed, notifyEventOf, notifyScopeOn, NOTIFY_OVERRIDES_MAX } from "@hermes/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const PREFIX = vi.hoisted(() => {
  const p = `nptest${Math.random().toString(36).slice(2, 10)}`;
  process.env.REDIS_CHANNEL_PREFIX = p;
  return p;
});

import { pushTokens } from "../src/db/schema";
import { projectChats, projects } from "../src/db/project-schema";
import { workspaceSessions, workspaces } from "../src/db/workspace-schema";
import { EXPO_PUSH_URL } from "../src/services/push";
import { notifySessions } from "../src/services/sessions";
import { edgeHeaders, json, magicSignin, makeApp, signup, type TestApp } from "./helpers";
import { redisKey } from "../src/lib/redis";

describe("notify rules (pure)", () => {
  it("the most specific setting wins: chat, then project, then workspace, then global", () => {
    const t = { sessionId: "c1", workspaceId: "w1", projectId: "p1" };
    let p = DEFAULT_NOTIFY_PREFS;
    expect(notifyScopeOn(p, t)).toEqual({ on: true, from: "global" });
    p = applyNotifyPatch(p, { scope: "global", on: false });
    expect(notifyAllowed(p, "done", t)).toBe(false);
    p = applyNotifyPatch(p, { scope: "workspace", id: "w1", on: true });
    expect(notifyScopeOn(p, t)).toEqual({ on: true, from: "workspace" });
    p = applyNotifyPatch(p, { scope: "project", id: "p1", on: false });
    expect(notifyScopeOn(p, t)).toEqual({ on: false, from: "project" });
    p = applyNotifyPatch(p, { scope: "chat", id: "c1", on: true });
    expect(notifyScopeOn(p, t)).toEqual({ on: true, from: "chat" });
    expect(notifyAllowed(p, "approval", { sessionId: "c2", workspaceId: "w1", projectId: "p1" })).toBe(false);
    p = applyNotifyPatch(p, { scope: "chat", id: "c1", on: null }); // back to inherit
    expect(notifyScopeOn(p, t).from).toBe("project");
  });

  it("event types are global filters; kinds map to events; overrides stay bounded", () => {
    const p = applyNotifyPatch(DEFAULT_NOTIFY_PREFS, { scope: "global", events: { done: false } });
    expect(p.events).toEqual({ done: false, question: true, approval: true });
    expect(notifyAllowed(p, "done", { sessionId: "x" })).toBe(false);
    expect(notifyAllowed(p, "question", { sessionId: "x" })).toBe(true);
    expect([notifyEventOf("session_done"), notifyEventOf("session_input"), notifyEventOf("node_approval"), notifyEventOf("helper_input", "question"), notifyEventOf("helper_input", "approval"), notifyEventOf("reminder_done")])
      .toEqual(["done", "approval", "approval", "question", "approval", null]);
    let q = DEFAULT_NOTIFY_PREFS;
    for (let i = 0; i < NOTIFY_OVERRIDES_MAX + 5; i++) q = applyNotifyPatch(q, { scope: "chat", id: `c${i}`, on: false });
    expect(Object.keys(q.chats)).toHaveLength(NOTIFY_OVERRIDES_MAX);
    expect(q.chats.c0).toBeUndefined();
  });
});

const expoCalls: any[] = [];
let t: TestApp;
beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (url === EXPO_PUSH_URL) { const m = JSON.parse(String(init.body)) as any[]; expoCalls.push(...m); return json(200, { data: m.map(() => ({ status: "ok" })) }); }
      throw new Error(`unexpected ${url}`);
    },
  });
});
afterAll(async () => {
  const keys = await t.ctx.redis.keys(`${PREFIX}:*`);
  if (keys.length) await t.ctx.redis.del(...keys);
  await t?.close();
});
const EXPO = (n: number) => `ExponentPushToken[notifyprefs${String(n).padStart(6, "0")}]`;
const setToken = async (userId: string, deviceId: string, token: string) => {
  const now = new Date(t.clock.now());
  await t.ctx.db.insert(pushTokens).values({ deviceId, userId, provider: "expo", token, createdAt: now, updatedAt: now });
};
const done = (sessionId: string, runId = "r1") => [{ kind: "session_done" as const, sessionId, runId, title: "T", failed: false }];

describe("notify settings API and pushes", () => {
  it("GET/PATCH /v1/settings/notify: defaults, one change at a time, refused shapes, other screens told", async () => {
    const u = await signup(t);
    const get = await t.app.inject({ method: "GET", url: "/v1/settings/notify", headers: u.headers });
    expect(get.json()).toEqual({ ...DEFAULT_NOTIFY_PREFS, projectChats: {} });
    const patch = (payload: object) => t.app.inject({ method: "PATCH", url: "/v1/settings/notify", headers: u.headers, payload });
    expect((await patch({ scope: "global", events: { done: false } })).json().events.done).toBe(false);
    expect((await patch({ scope: "chat", id: "s1", on: false })).json().chats).toEqual({ s1: false });
    const r = await patch({ scope: "workspace", id: "w1", on: true });
    expect(r.json()).toMatchObject({ on: true, events: { done: false, question: true, approval: true }, workspaces: { w1: true }, chats: { s1: false } });
    expect((await patch({ scope: "chat", on: true })).statusCode).toBe(400);
    expect((await patch({ scope: "nope" })).statusCode).toBe(400);
    // The whole settings object carries it too (one source for every screen).
    expect((await t.app.inject({ method: "GET", url: "/v1/settings", headers: u.headers })).json().notify.workspaces).toEqual({ w1: true });
  });

  it("a muted chat / project / workspace / event sends no push and keeps the notice owed", async () => {
    const u = await signup(t);
    const uid = u.auth.user.id;
    await setToken(uid, u.auth.device.id, EXPO(1));
    const patch = (payload: object) => t.app.inject({ method: "PATCH", url: "/v1/settings/notify", headers: u.headers, payload });
    expoCalls.length = 0;
    await patch({ scope: "chat", id: "m1", on: false });
    expect(await notifySessions(t.ctx, uid, done("m1"))).toBe(0);
    expect(await t.ctx.redis.get(redisKey("session-notice", uid, "m1", "r1", "session_done"))).toBeNull();
    expect(await notifySessions(t.ctx, uid, done("m2"))).toBe(1);
    // Project and workspace overrides follow the chat's membership; global off is beaten by a chat on.
    const [ws] = await t.ctx.db.insert(workspaces).values({ userId: uid, name: "Trip" } as never).returning();
    await t.ctx.db.insert(workspaceSessions).values({ userId: uid, sessionId: "m3", workspaceId: ws.id, addedBy: "user" });
    await patch({ scope: "workspace", id: ws.id, on: false });
    expect(await notifySessions(t.ctx, uid, done("m3"))).toBe(0);
    const [pr] = await t.ctx.db.insert(projects).values({ userId: uid, name: "Repo" } as never).returning();
    await t.ctx.db.insert(projectChats).values({ userId: uid, sessionId: "m3", projectId: pr.id });
    await patch({ scope: "project", id: pr.id, on: true });
    expect(await notifySessions(t.ctx, uid, done("m3"))).toBe(1); // project beats workspace
    expect((await t.app.inject({ method: "GET", url: "/v1/settings/notify", headers: u.headers })).json().projectChats).toEqual({ m3: pr.id });
    await patch({ scope: "global", on: false });
    expect(await notifySessions(t.ctx, uid, done("m4"))).toBe(0);
    await patch({ scope: "chat", id: "m4", on: true });
    expect(await notifySessions(t.ctx, uid, done("m4"))).toBe(1);
    await patch({ scope: "global", on: true, events: { approval: false } });
    expect(await notifySessions(t.ctx, uid, [{ kind: "session_input", sessionId: "m5", runId: "r1", title: null, failed: false }])).toBe(0);
    expect(await notifySessions(t.ctx, uid, done("m5"))).toBe(1);
    expect(expoCalls).toHaveLength(4);
  });

  it("the person at a device (a focused window on a chat) gets the notice there only, not on every device", async () => {
    const u = await signup(t);
    const uid = u.auth.user.id;
    const second = await magicSignin(t, u.email);
    await setToken(uid, u.auth.device.id, EXPO(2));
    await setToken(uid, second.auth.device.id, EXPO(3));
    expoCalls.length = 0;
    expect(await notifySessions(t.ctx, uid, done("a1"))).toBe(1 + 1); // nobody at a device: both
    expect(expoCalls.map((c) => c.to).sort()).toEqual([EXPO(2), EXPO(3)]);
    await t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: uid, deviceId: second.auth.device.id, foreground: true, viewing: "other" } });
    expoCalls.length = 0;
    expect(await notifySessions(t.ctx, uid, done("a2"))).toBe(1);
    expect(expoCalls.map((c) => c.to)).toEqual([EXPO(3)]);
  });
});
