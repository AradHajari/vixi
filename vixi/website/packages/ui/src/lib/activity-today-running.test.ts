import { describe, expect, it } from "vitest";
import { loadVixiToday } from "./activity-today";

const now = new Date(2026, 9, 29, 15, 0).getTime();
const at = new Date(2026, 9, 29, 14).getTime();
const call = { id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "x" }) } };
const msgs = [
  { role: "user", content: "", timestamp: at / 1000 },
  { role: "assistant", content: "", timestamp: at / 1000, tool_calls: [call] },
];
const client = (run_state: string) => ({
  sessions: async () => [{ id: "a", title: "Trip", last_active: at / 1000, run_state }],
  messages: async () => msgs,
  connections: async () => [],
  memory: async () => ({ tree: [], outline: "", facts: 0, undo: null }),
});

describe("loadVixiToday run state", () => {
  it("a live run's unanswered call is not reported failed/stopped", async () => {
    const r = await loadVixiToday(client("running") as never, now);
    expect(JSON.stringify(r.summary)).not.toMatch(/stopped|failed/i);
  });
  it("an idle chat's unanswered call is settled as stopped", async () => {
    const live = await loadVixiToday(client("running") as never, now);
    const idle = await loadVixiToday(client("idle") as never, now);
    expect(JSON.stringify(idle.summary)).not.toEqual(JSON.stringify(live.summary));
  });
});
