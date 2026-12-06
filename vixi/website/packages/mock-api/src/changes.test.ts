// File change history (docs/CODING.md): client.sessionChanges / changeDiff / undoChange / redoChange against the mock.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HermesClient, deviceKeyFromSeed, memoryStore, pairChanges } from "@hermes/client";
import { createMockServer } from "./server";

const server = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 50, wakeMs: 50, chunkMs: 2 });
let urls: { apiUrl: string; edgeUrl: string };
const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10)); };
beforeAll(async () => { urls = await server.start(); });
afterAll(async () => { await server.stop(); });

describe("change records", () => {
  it("lists, pairs, diffs, undoes with conflict → cascade, redoes", async () => {
    const key = deviceKeyFromSeed(new Uint8Array(32).fill(7));
    const c = new HermesClient({ ...urls, store: memoryStore(), deviceKey: async () => key, device: { name: "a", platform: "web" } });
    await c.signup("changes@example.com", "password123", "A");
    const s = await c.createSession();
    expect(await c.sessionChanges(s.id)).toEqual([]);
    for (const msg of ["edit the code", "fix the code again"]) {
      await c.sendMessage(s.id, msg);
      await until(async () => (await c.sessionState(s.id)).activeRunId === null);
    }
    const h = await c.history(s.id, { changes: true });
    expect(h.changes.map((x) => x.userText)).toEqual(["edit the code", "fix the code again"]);
    expect([...pairChanges(h.messages, h.changes).keys()].length).toBe(2);
    const [first, second] = h.changes;
    const d = await c.changeDiff(s.id, first!.id, first!.files[0]!.path);
    expect(d.diff).toContain("@@");
    const r1 = await c.undoChange(s.id, first!.id);
    expect(r1).toMatchObject({ ok: false, code: "conflict", later: [second!.id] });
    expect(await c.undoChange(s.id, first!.id, { cascade: true })).toMatchObject({ ok: true, ids: [second!.id, first!.id] });
    expect((await c.sessionChanges(s.id)).map((x) => x.state)).toEqual(["undone", "undone"]);
    expect(await c.redoChange(s.id, second!.id)).toMatchObject({ ok: true, ids: [second!.id] });
    expect(await c.undoChange(s.id, "c_gone")).toMatchObject({ ok: false, code: "not_found" });
  });
});
