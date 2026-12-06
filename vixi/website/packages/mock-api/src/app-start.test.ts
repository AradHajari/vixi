// The routes the app calls on every start and on every chat open (projects, notification settings, the context ring),
// and the emailed-code rule after a resend: each must answer like control and the instance agent do.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HermesClient, deviceKeyFromSeed, memoryStore } from "@hermes/client";
import { DEFAULT_NOTIFY_PREFS } from "@hermes/protocol";
import { WebSocket } from "ws";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 1 });
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 25)); };
let urls: { apiUrl: string; edgeUrl: string };
const mk = (seed: number) => {
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(seed));
  return new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "vitest", platform: "web" }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket });
};
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status);

beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

interface Repo { id: string; path: string; name: string; kind: string; vcs: string; position: number }
interface Project { id: string; name: string; pinned: boolean; archivedAt: string | null; memoryVersion: number; repos: Repo[]; chatCount?: number }

describe("emailed codes", () => {
  it("a resend keeps the earlier code valid, and the code that signs in uses up the others", async () => {
    const c = mk(71);
    const first = (await c.magicStart("codes@example.com")).devCode!;
    const second = (await c.magicStart("codes@example.com")).devCode!;
    // The words are control's: the sign-in form picks its message by them (packages/ui/src/lib/auth-errors.ts).
    await expect(c.magicVerify("codes@example.com", "000000")).rejects.toMatchObject({ status: 401, message: "Wrong code" });
    await c.magicVerify("codes@example.com", first, "Codes");
    expect((await c.me()).user.email).toBe("codes@example.com");
    await expect(mk(72).magicVerify("codes@example.com", second)).rejects.toMatchObject({ status: 401, message: "Code expired; request a new one" });
  });

  it("forgot password takes the earlier code after a resend too", async () => {
    const c = mk(73);
    await c.signup("reset@example.com", "password123", "Reset");
    const first = (await c.magicStart("reset@example.com")).devCode!;
    const second = (await c.magicStart("reset@example.com")).devCode!;
    const again = mk(74);
    await again.resetPassword("reset@example.com", first, "new-password-1");
    expect((await again.me()).user.email).toBe("reset@example.com");
    expect(await status(mk(75).resetPassword("reset@example.com", second, "new-password-2"))).toBe(401);
    await mk(76).login("reset@example.com", "new-password-1");
  });
});

describe("projects (control routes/projects.ts)", () => {
  it("lists none for a new account, then create, edit, folders, memory, a chat's project, delete", async () => {
    const c = mk(77);
    await c.signup("projects@example.com", "password123", "P");
    expect(await c.factory.projects.list()).toEqual({ projects: [] });

    const { project } = await c.factory.projects.create({ repos: [{ path: "/Users/mock/dev/storefront" }] }) as { project: Project };
    expect(project).toMatchObject({
      name: "storefront", emoji: null, color: null, computerId: null, status: "ready", statusDetail: null, pinned: false, archivedAt: null, memoryVersion: 1,
      agentPolicy: { allow: null, defaultAgent: "hermes", defaultModel: null },
      repos: [{ path: "/Users/mock/dev/storefront", name: "storefront", kind: "folder", remoteUrl: null, defaultBranch: null, vcs: "git", position: 0 }],
    });
    expect(await status(c.factory.projects.create({ repos: [{ path: "/a" }, { path: "/a" }] }))).toBe(400);
    expect(await status(c.factory.projects.get("nope"))).toBe(404);

    const second = (await c.factory.projects.create({ name: "Docs" }) as { project: Project }).project;
    expect(second.repos).toEqual([]);
    expect((await c.factory.projects.patch(project.id, { pinned: true, name: "Shop" }) as { project: Project }).project).toMatchObject({ pinned: true, name: "Shop" });
    // Pinned first, then the most recently active; each row carries its chat count.
    expect(((await c.factory.projects.list()).projects as Project[]).map((p) => [p.name, p.chatCount])).toEqual([["Shop", 0], ["Docs", 0]]);

    const withRepo = (await c.factory.projects.addRepo(second.id, { path: "/Users/mock/dev/docs", vcs: "none" }) as { project: Project }).project;
    expect(withRepo.repos).toMatchObject([{ name: "docs", vcs: "none", position: 0 }]);
    expect(await status(c.factory.projects.addRepo(second.id, { path: "/Users/mock/dev/docs" }))).toBe(409);
    expect((await c.factory.projects.removeRepo(second.id, withRepo.repos[0]!.id) as { project: Project }).project.repos).toEqual([]);

    expect((await c.factory.projects.memory(project.id)).memory).toMatchObject({ text: "", version: 1, updatedBy: "user" });
    expect((await c.factory.projects.putMemory(project.id, "Use pnpm.", 1)).memory).toEqual({ text: "Use pnpm.", version: 2 });
    expect(await status(c.factory.projects.putMemory(project.id, "Stale write.", 1))).toBe(409);
    expect(await c.factory.projects.approvals(project.id)).toEqual({ approvals: [] });

    await until(async () => (await c.instance()).status === "running");
    const s = await c.createSession();
    const set = await c.factory.projects.setSessionProject(s.id, { projectId: project.id });
    expect(set).toMatchObject({ sessionId: s.id, project: { id: project.id }, chat: { sessionId: s.id, projectId: project.id, repoId: project.repos[0]!.id, mode: "shared", worktreePath: null } });
    expect((await c.factory.projects.chats(project.id)).chats).toMatchObject([{ sessionId: s.id, mode: "shared" }]);
    expect(((await c.factory.projects.list()).projects as Project[])[0]).toMatchObject({ name: "Shop", chatCount: 1 });

    // An archived project leaves the list unless asked for; another account never sees it.
    await c.factory.projects.patch(second.id, { archived: true });
    expect(((await c.factory.projects.list()).projects as Project[]).map((p) => p.name)).toEqual(["Shop"]);
    expect(((await c.factory.projects.list(true)).projects as Project[]).map((p) => p.name).sort()).toEqual(["Docs", "Shop"]);
    const other = mk(78);
    await other.signup("projects2@example.com", "password123", "Q");
    expect(await other.factory.projects.list()).toEqual({ projects: [] });
    expect(await status(other.factory.projects.get(project.id))).toBe(404);

    expect(await c.factory.projects.remove(project.id)).toEqual({ ok: true });
    expect(await c.factory.projects.setSessionProject(s.id, { projectId: null })).toEqual({ sessionId: s.id, project: null, chat: null });
    expect(await status(c.factory.projects.get(project.id))).toBe(404);
  });
});

describe("notification settings (GET / PATCH /v1/settings/notify)", () => {
  it("defaults, one change at a time, pushed to open screens, kept apart per account", async () => {
    const c = mk(79);
    await c.signup("notify@example.com", "password123", "N");
    expect(await c.notifyPrefs()).toEqual({ ...DEFAULT_NOTIFY_PREFS, projectChats: {} });

    const frames: Array<{ kind: string; body?: unknown }> = [];
    const conn = c.connect({ onFrame: (f) => frames.push(f as { kind: string; body?: unknown }) });
    await until(() => frames.length > 0);
    expect(await c.setNotifyPref({ scope: "global", events: { done: false } })).toMatchObject({ on: true, events: { done: false, question: true, approval: true } });
    expect(await c.setNotifyPref({ scope: "chat", id: "ses_1", on: false })).toMatchObject({ chats: { ses_1: false } });
    await until(() => frames.filter((f) => f.kind === "settings.notify").length === 2);
    expect(frames.filter((f) => f.kind === "settings.notify").at(-1)!.body).toMatchObject({ chats: { ses_1: false } });
    conn.close();
    expect(await c.setNotifyPref({ scope: "chat", id: "ses_1", on: null })).toMatchObject({ chats: {} });
    expect(await status(c.setNotifyPref({ scope: "chat", on: true } as never))).toBe(400);
    expect((await c.me()).settings.notify.events.done).toBe(false);

    // `projectChats`: the chats of the projects that have an override.
    const { project } = await c.factory.projects.create({ name: "Quiet" }) as { project: Project };
    await c.factory.projects.setSessionProject("ses_9", { projectId: project.id });
    expect((await c.notifyPrefs()).projectChats).toEqual({});
    await c.setNotifyPref({ scope: "project", id: project.id, on: false });
    expect(await c.notifyPrefs()).toMatchObject({ projects: { [project.id]: false }, projectChats: { ses_9: project.id } });

    const other = mk(80);
    await other.signup("notify2@example.com", "password123", "O");
    expect(await other.notifyPrefs()).toEqual({ ...DEFAULT_NOTIFY_PREFS, projectChats: {} });
  });
});

describe("the context ring (GET / PUT /u/hermes-cloud/sessions/<id>/context)", () => {
  it("answers a meter with nothing measured, and keeps a chat's own summarize-at limit", async () => {
    const c = mk(81);
    await c.signup("context@example.com", "password123", "C");
    await until(async () => (await c.instance()).status === "running");
    const s = await c.createSession();
    const m = await c.sessionContext(s.id);
    expect(m).toMatchObject({
      v: 2, session_id: s.id, source: "none", stale: null, used_tokens: null, percent: null, percent_to_compaction: null, images: 0, last_call: null,
      breakdown: null, totals: null, compactions: { count: 0, last: null }, compact_at_override: null, cache_warm: false,
    });
    expect(m.compact_at_tokens).toBe(m.compact_at_default);
    expect(m.compact_at_tokens).toBeLessThanOrEqual(m.window_tokens);

    expect(await c.setSessionCompactionLimit(s.id, 150_000)).toMatchObject({ compact_at_tokens: 150_000, compact_at_override: 150_000 });
    expect((await c.sessionContext(s.id)).compact_at_override).toBe(150_000);
    expect(await status(c.setSessionCompactionLimit(s.id, 5))).toBe(400);
    expect(await c.setSessionCompactionLimit(s.id, null)).toMatchObject({ compact_at_override: null, compact_at_tokens: m.compact_at_default });
  });
});

describe("the Code section's start-up reads", () => {
  it("coding agents, usage, GitHub, the model picker, the next-prompt line and the cloud computer all answer", async () => {
    const c = mk(82);
    await c.signup("code@example.com", "password123", "Code");
    await until(async () => (await c.instance()).status === "running");
    const api = <T>(path: string, init?: { method?: string; json?: unknown }) => c.request<T>("api", path, init ?? {});
    expect(await api("/v1/coding/agents")).toEqual({ agents: [] });
    const usage = (await api<{ agents: Array<{ agent: string; source: string; windows: unknown[] }> }>("/v1/coding/usage")).agents;
    expect(usage.map((u) => u.agent)).toEqual(["claude-code", "codex", "opencode", "cursor", "antigravity", "gemini", "hermes"]);
    expect(usage.every((u) => u.source === "none" && u.windows.length === 0)).toBe(true);
    expect(await c.factory.github.status()).toEqual({ connected: false });
    expect(await c.assistText("followup", "What is the capital of France?")).toEqual({ text: "", model: "mock" });
    expect(await status(c.assistText("nope" as never, "x"))).toBe(400);
    expect(await c.factory.coding.models()).toMatchObject({ options: [{ id: "vixi:smart", agent: "vixi", default: false }, { id: "vixi:fast", default: true }], reported: ["vixi"] });
    expect(await c.factory.cloudOp("projects.browse.status")).toEqual({ granted: ["/opt/data/workspaces"], home: "/opt/data/workspaces" });
    await expect(c.factory.cloudOp("projects.nope")).rejects.toMatchObject({ code: "unknown_op" });
  });
});
