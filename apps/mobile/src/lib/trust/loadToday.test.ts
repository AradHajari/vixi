import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ sessions: [] as Array<Record<string, unknown>>, connections: [] as unknown[] }));
const history = vi.hoisted(() => vi.fn());
vi.mock("../hermes", () => ({ hermes: { history, connections: async () => [] } }));
vi.mock("../store", () => ({ getState: () => state }));
vi.mock("./outboxStore", () => ({ getApprovalLog: () => [], loadTrustStores: async () => {} }));

import { loadToday } from "./loadToday";

const now = new Date(2026, 9, 29, 15, 0).getTime();
const at = new Date(2026, 9, 29, 14).getTime() / 1000;
const call = { id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "x" }) } };

beforeEach(() => {
  history.mockResolvedValue({
    messages: [{ role: "user", content: "", timestamp: at }, { role: "assistant", content: "", timestamp: at, tool_calls: [call] }],
    runs: [],
  });
});

describe("loadToday run state", () => {
  it("passes the session's live state so a running chat's last call is not settled", async () => {
    state.sessions = [{ id: "a", title: "T", last_active: at, run_state: "running" }];
    const live = JSON.stringify(await loadToday(now));
    state.sessions = [{ id: "a", title: "T", last_active: at, run_state: "idle" }];
    const idle = JSON.stringify(await loadToday(now));
    expect(live).not.toEqual(idle);
  });
});
