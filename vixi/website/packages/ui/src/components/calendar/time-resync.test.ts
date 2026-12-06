import { describe, expect, it, vi } from "vitest";
import type { HermesClient } from "@hermes/client";
import { TimeStore } from "./use-time";
import { AgentsStore } from "../agents/use-agents";
import { isOrgApprovalFrame } from "../work-app/org";

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("reconnect resync of the time and agents stores (C2/C3)", () => {
  it("TimeStore.resync re-reads todos once they were loaded, never before", async () => {
    const todos = vi.fn(async () => [] as never[]);
    const client = { time: { todos, todoLists: async () => [], events: async () => ({ events: [], occurrences: [] }), automations: async () => [] } } as unknown as HermesClient;
    const s = new TimeStore(client, "u1");
    s.resync();
    await flush();
    expect(todos).not.toHaveBeenCalled();
    await s.loadTodos();
    const before = todos.mock.calls.length;
    s.resync();
    await flush(); await flush();
    expect(todos.mock.calls.length).toBeGreaterThan(before);
  });
  it("AgentsStore.refreshSoon(0) (the reconnect hook) reloads the roster", async () => {
    vi.useFakeTimers();
    try {
      const list = vi.fn(async () => []);
      const s = new AgentsStore({ agents: { list } } as unknown as HermesClient, "u1");
      s.refreshSoon(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(list).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
  it("org approval frames (asked, decided, expired) are recognised; payments are not", () => {
    expect(isOrgApprovalFrame({ kind: "org_approval" })).toBe(true);
    expect(isOrgApprovalFrame({ kind: "org_approval_decided" })).toBe(true);
    expect(isOrgApprovalFrame({ kind: "org_approval_expired" })).toBe(true);
    expect(isOrgApprovalFrame({ kind: "payment" })).toBe(false);
    expect(isOrgApprovalFrame(null)).toBe(false);
  });
});
