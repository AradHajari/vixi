// Workspaces (docs/handoffs/workspaces-contract.md A, G): assign + list filter, brief merge/limits, version conflict,
// user-wins rule, delete keeps chats, suggestions.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mergeBrief, normalizeBrief } from "../src/services/workspaces";
import { projectChats, projects } from "../src/db/project-schema";
import { instanceToken, instHeaders, listen, makeApp, signup, type TestApp } from "./helpers";
import { redisKey } from "../src/lib/redis";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

type H = Record<string, string>;
const req = async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, headers: H, payload?: unknown) => {
  const r = await t.app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};
const report = (h: H, sessions: unknown[]) => req("POST", "/internal/instance/sessions", h, { sessions });

describe("workspaces", () => {
  it("brief limits and merge (pure)", () => {
    const b = normalizeBrief({ summary: " s ", done: Array.from({ length: 35 }, (_, i) => `d${i}`), facts: ["A", "a", " b "] });
    expect(b.done).toHaveLength(30);
    expect(b.done[0]).toBe("d5"); // oldest dropped
    expect(b.facts).toEqual(["A", "b"]);
    const m = mergeBrief({ summary: "old", done: ["Learned X"], facts: ["likes maths", "lives in Paris"] },
      { doneAdd: ["learned x", "Learned Y"], factsAdd: ["Uses Python"], factsRemove: ["LIVES IN PARIS"] });
    expect(m).toEqual({ summary: "old", done: ["Learned X", "Learned Y"], facts: ["likes maths", "Uses Python"] });
  });

  it("create, assign, list filter, activity carries the workspace, delete keeps chats", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const ih = instHeaders(instanceToken(t, uid));
    const now = t.clock.now();
    expect((await report(ih, ["a", "b", "c"].map((id, i) => ({ id, title: `Chat ${id}`, runState: "idle", lastSeq: 1, lastActive: now - (i + 1) * 1000 })))).status).toBe(200);

    const own = await listen([`hermes:user:${uid}`]);
    const c = await req("POST", "/v1/workspaces", s.headers, { name: "Quantum physics", emoji: "⚛️", color: "#3366ff", kind: "learning", sessionIds: ["a", "pending-chat"] });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    const w = c.body.workspace;
    expect(w).toMatchObject({ name: "Quantum physics", kind: "learning", status: "active", sessionCount: 2, openTodos: 0, briefVersion: 1, archived: false });
    expect(w.todoListId).toBeTruthy();
    const lists = await req("GET", "/v1/todo-lists", s.headers);
    if (lists.status === 200) expect(JSON.stringify(lists.body)).toContain("Quantum physics");
    await own.waitFor((x) => x.message.includes("session.workspace") && x.message.includes("pending-chat"));

    const listIds = async (q: string) => (await req("GET", `/v1/sessions${q}`, s.headers)).body.sessions.map((x: { id: string }) => x.id);
    expect(await listIds(`?workspace=${w.id}`)).toEqual(["a"]);
    expect(await listIds("?workspace=none")).toEqual(["b", "c"]);
    expect(await listIds("?workspace=none&device=cloud")).toEqual(["b", "c"]);
    const rows = (await req("GET", "/v1/sessions", s.headers)).body.sessions;
    expect(rows[0]).toMatchObject({ id: "a", workspace: { id: w.id, name: "Quantum physics", emoji: "⚛️", color: "#3366ff", addedBy: "user" } });
    expect(rows[1].workspace).toBeNull();

    // A report on an assigned chat: workspace on session.activity, workspace last_active follows the chat.
    t.clock.advance(60_000);
    await report(ih, [{ id: "a", runState: "running", runId: "r1", lastSeq: 2, lastActive: t.clock.now() }]);
    const act = await own.waitFor((x) => x.message.includes("session.activity") && x.message.includes('"r1"'));
    expect(JSON.parse(act.message).body.workspace).toMatchObject({ id: w.id });
    expect((await req("GET", `/v1/workspaces/${w.id}`, s.headers)).body.workspace.lastActiveAt).toBe(t.clock.now());

    // Move b in, then unassign it.
    expect((await req("PUT", "/v1/sessions/b/workspace", s.headers, { workspaceId: w.id })).body.workspace.id).toBe(w.id);
    expect((await req("PUT", "/v1/sessions/b/workspace", s.headers, { workspaceId: null })).body).toEqual({ sessionId: "b", workspace: null });

    // Rename renames the todo list; GET list orders pinned first.
    const w2 = (await req("POST", "/v1/workspaces", s.headers, { name: "Job hunt" })).body.workspace;
    expect((await req("PATCH", `/v1/workspaces/${w2.id}`, s.headers, { pinned: true, name: "Job search" })).body.workspace).toMatchObject({ pinned: true, name: "Job search" });
    expect((await req("GET", "/v1/workspaces", s.headers)).body.workspaces.map((x: { name: string }) => x.name)).toEqual(["Job search", "Quantum physics"]);
    expect((await req("PATCH", `/v1/workspaces/${w2.id}`, s.headers, { archived: true })).body.workspace.archived).toBe(true);
    expect((await req("GET", "/v1/workspaces", s.headers)).body.workspaces).toHaveLength(1);
    expect((await req("GET", "/v1/workspaces?archived=1", s.headers)).body.workspaces).toHaveLength(2);

    // Delete keeps the chats (unassigned) and the todo list.
    expect((await req("DELETE", `/v1/workspaces/${w.id}`, s.headers)).body).toEqual({ ok: true });
    await own.waitFor((x) => x.message.includes("workspace.deleted"));
    own.close();
    expect(await listIds("")).toEqual(["a", "b", "c"]);
    expect(await listIds("?workspace=none")).toEqual(["a", "b", "c"]);
    expect((await req("GET", `/v1/workspaces/${w.id}`, s.headers)).status).toBe(404);
    // Another user cannot see or use it.
    const other = await signup(t);
    expect((await req("GET", `/v1/workspaces/${w2.id}`, other.headers)).status).toBe(404);
    expect((await req("PUT", "/v1/sessions/x/workspace", other.headers, { workspaceId: w2.id })).status).toBe(404);
  });

  it("brief: versions, conflict, agent merge, revert", async () => {
    const s = await signup(t);
    const ih = { ...instHeaders(instanceToken(t, s.auth.user.id)), "x-vixi-session": "chat1" };
    const w = (await req("POST", "/v1/workspaces", s.headers, { name: "Learn Rust" })).body.workspace;
    const put = await req("PUT", `/v1/workspaces/${w.id}/brief`, s.headers, { brief: { summary: "Basics", done: ["ownership"], facts: [] }, expectedVersion: 1 });
    expect(put.body.workspace).toMatchObject({ briefVersion: 2, brief: { summary: "Basics", done: ["ownership"], facts: [] } });
    const stale = await req("PUT", `/v1/workspaces/${w.id}/brief`, s.headers, { brief: { summary: "x", done: [], facts: [] }, expectedVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("version_conflict");
    expect((await req("PUT", `/v1/workspaces/${w.id}/brief`, s.headers, { brief: { summary: "x".repeat(801), done: [], facts: [] } })).status).toBe(400);

    const m = await req("PATCH", `/internal/instance/workspaces/${w.id}/brief`, ih, { doneAdd: ["Ownership", "borrowing"], factsAdd: ["uses VS Code"] });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.body.workspace).toMatchObject({ briefVersion: 3, brief: { summary: "Basics", done: ["ownership", "borrowing"], facts: ["uses VS Code"] } });
    const vs = (await req("GET", `/v1/workspaces/${w.id}/brief/versions`, s.headers)).body.versions;
    expect(vs.map((v: { version: number; actor: string }) => [v.version, v.actor])).toEqual([[3, "agent"], [2, "user"], [1, "user"]]);
    expect(vs[0].sessionId).toBe("chat1");
    const rv = await req("POST", `/v1/workspaces/${w.id}/brief/revert`, s.headers, { version: 2 });
    expect(rv.body.workspace).toMatchObject({ briefVersion: 4, brief: { summary: "Basics", done: ["ownership"] } });

    // Log upsert shows in detail and in the instance context; the chat's own entry is `current`.
    await req("POST", "/internal/instance/sessions/chat1/workspace", ih, { workspaceId: w.id, addedBy: "agent" });
    const log = await req("PUT", `/internal/instance/workspaces/${w.id}/log/chat1`, ih, { summary: "Covered ownership.", done: ["ownership"], next: ["lifetimes"] });
    expect(log.body.entry).toMatchObject({ sessionId: "chat1", summary: "Covered ownership.", next: ["lifetimes"] });
    await req("PUT", `/internal/instance/workspaces/${w.id}/log/chat1`, ih, { summary: "Covered ownership and borrowing." });
    const d = (await req("GET", `/v1/workspaces/${w.id}`, s.headers)).body.workspace;
    expect(d.log).toHaveLength(1);
    expect(d.log[0].summary).toBe("Covered ownership and borrowing.");
    const cx = (await req("GET", "/internal/instance/workspaces/context?session=chat1", ih)).body;
    expect(cx.workspace).toMatchObject({ id: w.id, briefVersion: 4, log: [], current: { summary: "Covered ownership and borrowing." } });
    expect((await req("GET", "/internal/instance/workspaces", ih)).body.workspaces[0]).toMatchObject({ id: w.id, summary: "Basics" });
  });

  it("user wins over agent/auto moves for 24 h; suggestions", async () => {
    const s = await signup(t);
    const ih = instHeaders(instanceToken(t, s.auth.user.id));
    const a = (await req("POST", "/v1/workspaces", s.headers, { name: "A" })).body.workspace;
    const b = (await req("POST", "/internal/instance/workspaces", ih, { name: "B" })).body.workspace;
    const agentMove = (sid: string, workspaceId: string | null, addedBy = "auto") => req("POST", `/internal/instance/sessions/${sid}/workspace`, ih, { workspaceId, addedBy });

    // Agent may place a chat nobody placed; the user then moves it; the agent may not move it back.
    expect((await agentMove("s1", a.id)).body.workspace).toMatchObject({ id: a.id, addedBy: "auto" });
    await req("PUT", "/v1/sessions/s1/workspace", s.headers, { workspaceId: b.id });
    const refused = await agentMove("s1", a.id, "agent");
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("user_choice");
    expect((await agentMove("s1", b.id)).status).toBe(200); // same place: fine
    // A user removal is respected too.
    await req("PUT", "/v1/sessions/s2/workspace", s.headers, { workspaceId: null });
    expect((await agentMove("s2", a.id)).status).toBe(409);

    // Suggestions: ignored for an assigned chat; listed, dismissed (then ignored), accepted (new workspace + related chats).
    expect((await req("POST", "/internal/instance/workspace-suggestions", ih, { sessionId: "s1", workspaceId: a.id, confidence: 0.7 })).body).toEqual({ suggestion: null });
    const sg = await req("POST", "/internal/instance/workspace-suggestions", ih, { sessionId: "s3", workspaceId: a.id, confidence: 0.7 });
    expect(sg.body.suggestion).toMatchObject({ sessionId: "s3", workspace: { id: a.id, name: "A" } });
    const gl = await req("GET", "/v1/workspace-suggestions?session=s3", s.headers);
    expect(gl.body.suggestions, JSON.stringify(gl)).toHaveLength(1);
    expect((await req("POST", "/v1/workspace-suggestions/s3/dismiss", s.headers)).body).toEqual({ ok: true });
    expect((await req("GET", "/v1/workspace-suggestions", s.headers)).body.suggestions).toHaveLength(0);
    expect((await req("POST", "/internal/instance/workspace-suggestions", ih, { sessionId: "s3", workspaceId: a.id, confidence: 0.9 })).body.suggestion).toBeNull();

    await req("POST", "/internal/instance/workspace-suggestions", ih, { sessionId: "s4", newName: "Job hunt", newEmoji: "💼", relatedSessionIds: ["s5"], confidence: 0.75 });
    const acc = await req("POST", "/v1/workspace-suggestions/s4/accept", s.headers, {});
    expect(acc.body.workspace).toMatchObject({ name: "Job hunt", emoji: "💼", sessionCount: 2 });
    expect((await req("GET", `/v1/workspace-suggestions?session=s4`, s.headers)).body.suggestions).toHaveLength(0);

    // A chat in a project: no suggestion is stored or listed, and the instance context says so (the router never runs).
    await req("POST", "/internal/instance/workspace-suggestions", ih, { sessionId: "p1", workspaceId: a.id, confidence: 0.7 });
    expect((await req("GET", "/v1/workspace-suggestions?session=p1", s.headers)).body.suggestions).toHaveLength(1);
    const [proj] = await t.ctx.db.insert(projects).values({ userId: s.auth.user.id, name: "Repo" }).returning();
    await t.ctx.db.insert(projectChats).values({ userId: s.auth.user.id, sessionId: "p1", projectId: proj!.id });
    expect((await req("GET", "/v1/workspace-suggestions?session=p1", s.headers)).body.suggestions).toHaveLength(0);
    expect((await req("POST", "/internal/instance/workspace-suggestions", ih, { sessionId: "p1", newName: "X", confidence: 0.9 })).body).toEqual({ suggestion: null });
    expect((await req("GET", "/internal/instance/workspaces/context?session=p1", ih)).body).toMatchObject({ workspace: null, inProject: true, recentUnassigned: [] });
    expect((await req("GET", "/internal/instance/workspaces/context?session=s9", ih)).body).toMatchObject({ inProject: false });

    // After 24 h the agent may move it (redis TTL is real time, so clear it like an expiry would).
    t.clock.advance(25 * 3600_000);
    await t.ctx.redis.del(redisKey("ws-user-choice", s.auth.user.id, "s1"));
    expect((await agentMove("s1", a.id)).status).toBe(200); // instance tokens outlive the clock jump
  });
});
