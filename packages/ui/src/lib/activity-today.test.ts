import { describe, expect, it } from "vitest";
import { loadVixiToday } from "./activity-today";

const now = new Date(2026, 9, 29, 15, 0).getTime();
const at = (h: number) => new Date(2026, 9, 29, h).getTime();
const msg = (role: string, ts: number, extra: Record<string, unknown> = {}) => ({ role, content: "", timestamp: ts / 1000, ...extra });

describe("loadVixiToday", () => {
  it("reads today's chats, counts unreadable ones and today's memory", async () => {
    const client = {
      sessions: async () => [
        { id: "a", title: "Trip", last_active: at(14) / 1000 },
        { id: "b", title: "Broken", last_active: at(13) / 1000 },
        { id: "old", title: "Yesterday", last_active: new Date(2026, 9, 28, 20).getTime() / 1000 },
      ],
      messages: async (id: string) => {
        if (id === "b") throw new Error("asleep");
        return [
          msg("user", at(14)),
          msg("assistant", at(14), { tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "flights" }) } }] }),
          msg("tool", at(14), { tool_call_id: "c1", content: "{}" }),
        ];
      },
      connections: async () => [],
      memory: async () => ({ tree: [{ path: "me", name: "Me", summary: "", count: 1, children: [], facts: [{ date: "2026-10-29", text: "x", source: "s1" }] }], outline: "", facts: 1, undo: null }),
    };
    const r = await loadVixiToday(client as never, now);
    expect(r.unread).toBe(1);
    expect(r.more).toBe(0);
    expect(r.memory).toEqual({ learned: 1, added: 0 });
    expect(r.summary.chats.map((c) => [c.title, c.steps])).toEqual([["Trip", 1]]);
    expect(r.summary.apps.map((a) => a.id)).toContain("web");
  });
  it("hides memory when it can't be read", async () => {
    const client = { sessions: async () => [], messages: async () => [], connections: async () => { throw new Error("x"); }, memory: async () => { throw new Error("x"); } };
    const r = await loadVixiToday(client as never, now);
    expect(r).toMatchObject({ memory: null, unread: 0 });
    expect(r.summary.chats).toEqual([]);
  });
});
