// Workspaces mock (docs/handoffs/workspaces-contract.md A, C) through the real client.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HermesClient, deviceKeyFromSeed, memoryStore } from "@hermes/client";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 2 });
let urls: { apiUrl: string; edgeUrl: string };
beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

describe("workspaces mock", () => {
  it("create, assign, filter, brief, suggestions, delete", async () => {
    const c = new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32).fill(7)), device: { name: "w", platform: "web" } });
    await c.signup("ws@example.com", "password123", "W");
    const s1 = await c.createSession(); const s2 = await c.createSession();
    const w = await c.createWorkspace({ name: "Quantum physics", emoji: "⚛️", kind: "learning", sessionIds: [s1.id] });
    expect(w).toMatchObject({ name: "Quantum physics", sessionCount: 1, briefVersion: 1 });
    expect((await c.time.todoLists()).some((l) => l.id === w.todoListId)).toBe(true);
    expect((await c.controlSessions(50, undefined, w.id)).map((x) => x.id)).toEqual([s1.id]);
    expect((await c.controlSessions(50, undefined, "none")).map((x) => x.id)).toEqual([s2.id]);
    expect((await c.controlSessions(50)).find((x) => x.id === s1.id)?.workspace).toMatchObject({ id: w.id, addedBy: "user" });
    const b = await c.setWorkspaceBrief(w.id, { summary: "Superposition", done: ["intro"], facts: [] }, 1);
    expect(b.briefVersion).toBe(2);
    await expect(c.setWorkspaceBrief(w.id, { summary: "x", done: [], facts: [] }, 1)).rejects.toMatchObject({ code: "version_conflict" });
    expect((await c.workspaceBriefVersions(w.id)).map((v) => v.version)).toEqual([2, 1]);
    await fetch(`${urls.apiUrl}/__mock/workspaces/suggest`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "ws@example.com", sessionId: s2.id, workspaceId: w.id, confidence: 0.7 }) });
    expect(await c.workspaceSuggestions(s2.id)).toHaveLength(1);
    expect((await c.acceptWorkspaceSuggestion(s2.id)).sessionCount).toBe(2);
    expect((await c.setSessionWorkspace(s2.id, null)).workspace).toBeNull();
    await c.deleteWorkspace(w.id);
    expect(await c.workspaces()).toEqual([]);
    expect((await c.controlSessions(50)).every((x) => x.workspace === null)).toBe(true);
  });
});
