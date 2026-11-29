// "Fork chat from here": the fork joins its parent's workspace and project in the same call that first stores its row.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instanceToken, instHeaders, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

type H = Record<string, string>;
const req = async (method: "GET" | "POST" | "PUT", url: string, headers: H, payload?: unknown) => {
  const r = await t.app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: r.statusCode, body: r.body ? r.json() : null };
};

describe("fork inheritance", () => {
  it("the fork's first report puts it in the parent's workspace and project (worktree parent -> shared fork, same repo)", async () => {
    const s = await signup(t);
    const ih = instHeaders(instanceToken(t, s.auth.user.id));
    const now = t.clock.now();
    const row = (id: string, extra: object = {}) => ({ id, title: id, runState: "idle", lastSeq: 1, lastActive: now, ...extra });
    expect((await req("POST", "/internal/instance/sessions", ih, { sessions: [row("parent")] })).status).toBe(200);
    const ws = (await req("POST", "/v1/workspaces", s.headers, { name: "Trip", kind: "personal", sessionIds: ["parent"] })).body.workspace;
    const pr = (await req("POST", "/v1/projects", s.headers, { name: "shop", repos: [{ path: "/Users/a/dev/shop", vcs: "git" }] })).body.project;
    expect((await req("PUT", "/v1/sessions/parent/project", s.headers, { projectId: pr.id, repoId: pr.repos[0].id, mode: "shared" })).status).toBe(200);
    expect((await req("PUT", `/v1/projects/${pr.id}/chats/parent/worktree`, s.headers, { repoId: pr.repos[0].id, worktreePath: "/tmp/wt/parent", worktreeBranch: "vixi/parent", baseBranch: "main" })).status).toBe(200);

    // A plain chat (no forkOf) is not grouped; the fork's first report names its parent.
    expect((await req("POST", "/internal/instance/sessions", ih, { sessions: [row("plain"), row("fork", { forkOf: "parent" })] })).status).toBe(200);
    const rows: Array<{ id: string; workspace: { id: string } | null }> = (await req("GET", "/v1/sessions", s.headers)).body.sessions;
    expect(rows.find((r) => r.id === "fork")!.workspace?.id).toBe(ws.id);
    expect(rows.find((r) => r.id === "plain")!.workspace).toBeNull();
    const chats = (await req("GET", `/v1/projects/${pr.id}/chats`, s.headers)).body.chats as Array<{ sessionId: string; repoId: string; mode: string; worktreePath: string | null }>;
    const fork = chats.find((c) => c.sessionId === "fork")!;
    // never one worktree for two chats: the fork joins as a shared chat and the app gives it its own worktree
    expect(fork).toMatchObject({ repoId: pr.repos[0].id, mode: "shared", worktreePath: null });
    expect(chats.find((c) => c.sessionId === "parent")).toMatchObject({ mode: "worktree", worktreePath: "/tmp/wt/parent" });
    expect(chats.find((c) => c.sessionId === "plain")).toBeUndefined();

    // A later report with forkOf (an existing row) changes nothing; a placement the person made since wins.
    await req("PUT", "/v1/sessions/fork/workspace", s.headers, { workspaceId: null });
    await req("POST", "/internal/instance/sessions", ih, { sessions: [row("fork", { forkOf: "parent", lastActive: now + 1 })] });
    expect((await req("GET", "/v1/sessions", s.headers)).body.sessions.find((r: { id: string }) => r.id === "fork").workspace).toBeNull();
  });

  it("PUT /v1/sessions/:id/inherit is the idempotent app-side call and says what the parent had", async () => {
    const s = await signup(t);
    const ws = (await req("POST", "/v1/workspaces", s.headers, { name: "Jobs", kind: "jobs", sessionIds: ["p2"] })).body.workspace;
    const pr = (await req("POST", "/v1/projects", s.headers, { name: "api", repos: [{ path: "/Users/a/dev/api", vcs: "git" }] })).body.project;
    await req("PUT", "/v1/sessions/p2/project", s.headers, { projectId: pr.id, repoId: pr.repos[0].id, mode: "worktree" });
    const a = await req("PUT", "/v1/sessions/f2/inherit", s.headers, { from: "p2" });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.workspace).toMatchObject({ id: ws.id });
    expect(a.body.project).toMatchObject({ projectId: pr.id, repoId: pr.repos[0].id, parentMode: "worktree" });
    const b = await req("PUT", "/v1/sessions/f2/inherit", s.headers, { from: "p2" });
    expect(b.status).toBe(200);
    expect((await req("GET", `/v1/projects/${pr.id}/chats`, s.headers)).body.chats.filter((c: { sessionId: string }) => c.sessionId === "f2")).toHaveLength(1);
    // a chat with nothing to inherit
    expect((await req("PUT", "/v1/sessions/f3/inherit", s.headers, { from: "nothing" })).body).toMatchObject({ workspace: null, project: null });
  });
});
