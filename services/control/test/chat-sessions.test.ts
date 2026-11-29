// Cross-device sessions (contract docs/handoffs/cross-device-contract.md, Control): the instance reports, every device lists.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chatSessions, devices } from "../src/db/schema";
import { instanceToken, instHeaders, listen, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

const report = (h: Record<string, string>, sessions: unknown[]) => t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: h, payload: { sessions } });
const post = (h: Record<string, string>, payload: Record<string, unknown>) => t.app.inject({ method: "POST", url: "/internal/instance/sessions", headers: h, payload });
const ids = async (h: Record<string, string>) => (await t.app.inject({ method: "GET", url: "/v1/sessions", headers: h })).json().sessions.map((x: { id: string }) => x.id);

// QA-022: internal subagent / swarm-child chats are never a user chat: not indexed, not listed.
describe("internal subagent sessions", () => {
  it("never lists or indexes a 'Subagent:' session and hides one already stored", async () => {
    const s = await signup(t);
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const now = t.clock.now();
    const row = (id: string, title: string, runState = "running") => ({ id, title, runState, runId: "run_x", lastSeq: 1, lastActive: now });
    await t.ctx.db.insert(chatSessions).values({ userId: s.auth.user.id, id: "api_old_child", title: "Subagent: RUN CONTEXT (run run_1; you are member sa-0)", runState: "idle", lastSeq: 1, lastActive: new Date(now - 1000), updatedAt: new Date(now) });
    const r = await report(h, [row("api_real", "Real chat", "idle"), row("api_child", "Subagent: RUN CONTEXT (run run_2; you are member sa-1)"), row("api_child2", "  subagent: other")]);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().applied).toBe(1);
    expect(await ids(s.headers)).toEqual(["api_real"]);
  });
});

describe("chat sessions index", () => {
  it("upserts reports, emits session.activity per row and lists them newest first with origin.online", async () => {
    const s = await signup(t);
    const other = await signup(t);
    const now = t.clock.now();
    const [node] = await t.ctx.db.insert(devices).values({ userId: s.auth.user.id, name: "MacBook Pro", platform: "node", os: "macos", publicKey: "pk-node", lastSeenAt: new Date(now - 60_000) }).returning();
    const [stale] = await t.ctx.db.insert(devices).values({ userId: s.auth.user.id, name: "Old PC", platform: "node", os: "windows", publicKey: "pk-old", lastSeenAt: new Date(now - 3 * 3600_000) }).returning();
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const own = await listen([`hermes:user:${s.auth.user.id}`]);

    const mac = { kind: "node", deviceId: node!.id, name: "MacBook Pro", os: "macos" };
    const r = await report(h, [
      { id: "api_a", title: "Cloud chat", origin: { kind: "cloud", deviceId: null, name: "Vixi cloud", os: "web" }, runState: "idle", runId: null, lastSeq: 4, lastActive: now - 5000 },
      { id: "api_b", title: "Laptop run", origin: mac, runState: "running", runId: "run_1", lastSeq: 9, lastActive: now - 1000 },
      { id: "api_c", title: null, origin: { kind: "node", deviceId: stale!.id, name: "Old PC", os: "windows" }, runState: "completed", runId: "run_0", lastSeq: 2, lastActive: now - 9000 },
    ]);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().applied).toBe(3);
    const m = await own.waitFor((x) => x.message.includes("api_b"));
    const macDev = { id: node!.id, name: "MacBook Pro", os: "macos", online: true, state: "connected", isDefault: true, lastUsedAt: null };
    const oldDev = { id: stale!.id, name: "Old PC", os: "windows", online: false, state: "connected", isDefault: true, lastUsedAt: null };
    expect(JSON.parse(m.message)).toEqual({ ch: "events", kind: "session.activity", body: { sessionId: "api_b", runId: "run_1", runState: "running", lastSeq: 9, title: "Laptop run", origin: mac, lastActive: now - 1000, devices: [macDev], workspace: null } });
    await new Promise((res) => setTimeout(res, 100));
    expect(own.messages.filter((x) => x.message.includes("session.activity"))).toHaveLength(3);
    own.close();

    // Later report: no origin and no title (keeps both), new run state; an older report (reordered batch) is ignored.
    expect((await report(h, [{ id: "api_b", runState: "waiting_for_approval", runId: "run_1", lastSeq: 12, lastActive: now }])).json().applied).toBe(1);
    expect((await report(h, [{ id: "api_b", runState: "running", runId: "run_1", lastSeq: 10, lastActive: now - 500 }])).json().applied).toBe(0);

    const l = await t.app.inject({ method: "GET", url: "/v1/sessions", headers: s.headers });
    expect(l.statusCode, l.body).toBe(200);
    expect(l.json().sessions).toEqual([
      { id: "api_b", title: "Laptop run", origin: { ...mac, online: true }, runState: "waiting_for_approval", runId: "run_1", lastSeq: 12, lastActive: now, devices: [macDev], workspace: null },
      { id: "api_a", title: "Cloud chat", origin: { kind: "cloud", deviceId: null, name: "Vixi cloud", os: "web", online: true }, runState: "idle", runId: null, lastSeq: 4, lastActive: now - 5000, devices: [], workspace: null },
      { id: "api_c", title: null, origin: { kind: "node", deviceId: stale!.id, name: "Old PC", os: "windows", online: false }, runState: "completed", runId: "run_0", lastSeq: 2, lastActive: now - 9000, devices: [oldDev], workspace: null },
    ]);
    expect((await t.app.inject({ method: "GET", url: "/v1/sessions?limit=1", headers: s.headers })).json().sessions.map((x: { id: string }) => x.id)).toEqual(["api_b"]);
    // Rows belong to the account: another user sees none of them.
    expect((await t.app.inject({ method: "GET", url: "/v1/sessions", headers: other.headers })).json()).toEqual({ sessions: [] });
  });

  it("refuses bad bodies, oversize batches and non-instance callers", async () => {
    const s = await signup(t);
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const row = (i: number) => ({ id: `api_${i}`, runState: "idle", lastSeq: 0, lastActive: 1 });
    expect((await report(h, [{ ...row(1), runState: "bogus" }])).statusCode).toBe(400);
    expect((await report(h, [])).statusCode).toBe(400);
    expect((await report(h, Array.from({ length: 101 }, (_, i) => row(i)))).statusCode).toBe(400);
    expect((await report(h, Array.from({ length: 100 }, (_, i) => row(i)))).json().applied).toBe(100);
    expect((await report(s.headers, [row(1)])).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/v1/sessions" })).statusCode).toBe(401);
  });

  it("deletes reported ids and emits session.deleted; an id both reported and deleted ends up deleted", async () => {
    const s = await signup(t);
    const other = await signup(t);
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const oh = instHeaders(instanceToken(t, other.auth.user.id));
    const row = (id: string, at: number) => ({ id, title: id, runState: "completed", lastSeq: 1, lastActive: at });
    expect((await report(h, [row("a", 1000), row("b", 2000), row("c", 3000)])).json().applied).toBe(3);
    expect((await report(oh, [row("a", 1000)])).json().applied).toBe(1);
    const own = await listen([`hermes:user:${s.auth.user.id}`]);

    // Deletes-only body (old control would refuse it; this one applies it).
    const r = await post(h, { deleted: ["a", "nope"] });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ applied: 0, deleted: 1 });
    const m = await own.waitFor((x) => x.message.includes("session.deleted"));
    expect(JSON.parse(m.message)).toEqual({ ch: "events", kind: "session.deleted", body: { sessionId: "a" } });
    own.close();
    expect(await ids(s.headers)).toEqual(["c", "b"]);
    // Scoped to the instance's user: the other account keeps its "a".
    expect(await ids(other.headers)).toEqual(["a"]);

    // Same id in both lists: the delete wins.
    expect((await post(h, { sessions: [row("b", 9000), row("d", 9000)], deleted: ["b"] })).json()).toMatchObject({ applied: 1, deleted: 1 });
    expect(await ids(s.headers)).toEqual(["d", "c"]);

    // Nothing to apply is a bad request.
    expect((await post(h, { sessions: [] })).statusCode).toBe(400);
    expect((await post(h, { sessions: [], deleted: [] })).statusCode).toBe(400);
    expect((await post(h, { deleted: Array.from({ length: 101 }, (_, i) => `x${i}`) })).statusCode).toBe(400);
  });

  it("stores reported devices, joins names / online, filters by device and keeps devices when a report omits them", async () => {
    const s = await signup(t);
    const now = t.clock.now();
    const [mac] = await t.ctx.db.insert(devices).values({ userId: s.auth.user.id, name: "Mac", platform: "node", os: "macos", publicKey: "pk-m", lastSeenAt: new Date(now - 1000) }).returning();
    const [pc] = await t.ctx.db.insert(devices).values({ userId: s.auth.user.id, name: "PC", platform: "node", os: "windows", publicKey: "pk-p", lastSeenAt: new Date(now - 1000) }).returning();
    const [gone] = await t.ctx.db.insert(devices).values({ userId: s.auth.user.id, name: "Gone", platform: "node", os: "linux", publicKey: "pk-g", revokedAt: new Date(now - 1000) }).returning();
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const cloud = { kind: "cloud", deviceId: null, name: "Vixi cloud", os: "web" };
    const own = await listen([`hermes:user:${s.auth.user.id}`]);
    const r = await report(h, [
      { id: "d_1", origin: cloud, runState: "idle", lastSeq: 1, lastActive: now - 3000, devices: [
        { deviceId: mac!.id.toUpperCase(), state: "connected", isDefault: true, lastUsedAt: now - 3000 },
        { deviceId: pc!.id, state: "disconnected", isDefault: false, lastUsedAt: null },
        { deviceId: gone!.id, state: "connected", isDefault: false, lastUsedAt: null }] },
      { id: "d_2", origin: cloud, runState: "idle", lastSeq: 1, lastActive: now - 2000, devices: [] },
    ]);
    expect(r.statusCode, r.body).toBe(200);
    const ev = JSON.parse((await own.waitFor((x) => x.message.includes("d_1"))).message);
    own.close();
    const d1 = [
      { id: mac!.id, name: "Mac", os: "macos", online: true, state: "connected", isDefault: true, lastUsedAt: now - 3000 },
      { id: pc!.id, name: "PC", os: "windows", online: true, state: "disconnected", isDefault: false, lastUsedAt: null },
    ];
    expect(ev.body.devices).toEqual(d1);                                   // revoked device dropped
    const list = async (q: string) => (await t.app.inject({ method: "GET", url: `/v1/sessions${q}`, headers: s.headers })).json();
    expect((await list("")).sessions.find((x: { id: string }) => x.id === "d_1").devices).toEqual(d1);
    expect((await list(`?device=${pc!.id}`)).sessions.map((x: { id: string }) => x.id)).toEqual(["d_1"]);
    expect((await list("?device=cloud")).sessions.map((x: { id: string }) => x.id)).toEqual(["d_2"]);
    expect((await t.app.inject({ method: "GET", url: "/v1/sessions?device=nope", headers: s.headers })).statusCode).toBe(400);
    // a later report without devices keeps them
    expect((await report(h, [{ id: "d_1", runState: "running", lastSeq: 2, lastActive: now }])).json().applied).toBe(1);
    expect((await list(`?device=${mac!.id}`)).sessions[0].devices).toEqual(d1);
    expect((await report(h, [{ id: "d_1", runState: "idle", lastSeq: 3, lastActive: now + 1, devices: [{ deviceId: "bad", state: "connected", isDefault: true, lastUsedAt: null }] }])).statusCode).toBe(400);
  });

  it("serves the index to the instance for its reconcile, scoped to its user", async () => {
    const s = await signup(t);
    const other = await signup(t);
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    await report(h, [{ id: "old", title: "Use the terminal tool", runState: "idle", lastSeq: 0, lastActive: 1000 }, { id: "new", title: null, runState: "idle", lastSeq: 0, lastActive: 5000 }]);
    await report(instHeaders(instanceToken(t, other.auth.user.id)), [{ id: "theirs", runState: "idle", lastSeq: 0, lastActive: 9000 }]);
    const r = await t.app.inject({ method: "GET", url: "/internal/instance/sessions", headers: h });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ sessions: [{ id: "new", title: null, lastActive: 5000 }, { id: "old", title: "Use the terminal tool", lastActive: 1000 }] });
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/sessions", headers: s.headers })).statusCode).toBe(401);
  });

  it("lists runState cancelled right after a stopped run (UX-CHAT-3 guard)", async () => {
    const s = await signup(t);
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    await report(h, [{ id: "api_s", runState: "running", runId: "run_1", lastSeq: 3, lastActive: 1000 }]);
    await report(h, [{ id: "api_s", runState: "cancelled", runId: "run_1", lastSeq: 6, lastActive: 2000 }]);
    const l = (await t.app.inject({ method: "GET", url: "/v1/sessions", headers: s.headers })).json().sessions;
    expect(l).toMatchObject([{ id: "api_s", runState: "cancelled", runId: "run_1" }]);
  });
});
