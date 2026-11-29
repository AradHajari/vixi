import { describe, expect, it, vi } from "vitest";
import { applyToolProgress, toolProgressOf, type ToolCall } from "./activity";
import { HermesClient, approvalOverLimitOf, snippetParts, toChatEvent } from "./index";

const call = (over: Partial<ToolCall> = {}): ToolCall => ({
  id: "t1", name: "mcp_files_convert", args: null, preview: null, status: "running", startedAt: 1, endedAt: null, textOffset: 0, callId: "c1", ...over,
});

describe("tool.progress", () => {
  it("reads percent + message keyed by the call id; thinking deltas are not progress", () => {
    expect(toolProgressOf({ tool_call_id: "c1", tool_name: "x", percent: 42.4, message: " Pages 1-10 " })).toEqual({ callId: "c1", progress: { percent: 42, message: "Pages 1-10" } });
    expect(toolProgressOf({ tool_call_id: "c1", percent: null, message: "Working" })?.progress).toEqual({ percent: null, message: "Working" });
    expect(toolProgressOf({ tool_name: "_reasoning", delta: "hmm" })).toBeNull();
    expect(toolProgressOf({ tool_call_id: "c1", percent: null, message: null })).toBeNull();
    expect(toolProgressOf({ tool_call_id: "c1", percent: 250 })?.progress.percent).toBe(100);
  });
  it("lands on the running row only, keeping the last known percent", () => {
    const rows = [call(), call({ id: "t2", callId: "c2", status: "done" })];
    const a = applyToolProgress(rows, { tool_call_id: "c1", percent: 30, message: "Reading" })!;
    expect(a[0]!.progress).toEqual({ percent: 30, message: "Reading" });
    const b = applyToolProgress(a, { tool_call_id: "c1", percent: null, message: "Still reading" })!;
    expect(b[0]!.progress).toEqual({ percent: 30, message: "Still reading" });
    expect(applyToolProgress(rows, { tool_call_id: "c2", percent: 50 })).toBeNull();
    expect(applyToolProgress(rows, { tool_call_id: "nope", percent: 50 })).toBeNull();
  });
});

describe("approval over the spend limit", () => {
  it("keeps only the over-limit flag of the p10 cost object (no prices on cards)", () => {
    const cost = { server: "render", tool: "page", unit: "credits", low: 2, high: 5, note: "per page", spent: 95, limit: 100, over: true };
    const e = toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r", request_id: "q", command: "MCP tool…", description: "d", choices: ["once", "deny"], cost }) });
    const a = (e as unknown as { approval: Record<string, unknown> }).approval;
    expect(a.overLimit).toBe(true);
    expect("cost" in a).toBe(false);
    expect(approvalOverLimitOf({ high: 1, over: false })).toEqual({});
    expect(approvalOverLimitOf(undefined)).toEqual({});
    const plain = toChatEvent({ event: "approval.request", data: JSON.stringify({ run_id: "r", command: "ls", description: "d" }) });
    expect("overLimit" in (plain as { approval: object }).approval).toBe(false);
  });
});

describe("chat search + background", () => {
  it("splits snippets at the match markers", () => {
    expect(snippetParts("...a cabin near the >>>nimbus<<< glacier\nfor")).toEqual([
      { text: "...a cabin near the ", hit: false }, { text: "nimbus", hit: true }, { text: " glacier for", hit: false }]);
    expect(snippetParts("")).toEqual([]);
  });
  it("searchSessions and backgroundProcesses call the instance and map rows", async () => {
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: { get: async () => null, set: async () => {}, delete: async () => {} } as never, deviceKey: async () => ({}) as never, device: { name: "t", platform: "web" } });
    const req = vi.spyOn(c as unknown as { request: (...a: unknown[]) => Promise<unknown> }, "request");
    req.mockResolvedValueOnce({ results: [{ session_id: "s1", title: "Trip", snippet: ">>>nimbus<<<", role: "user", last_active: 1700000000 }, { title: "no id" }] });
    expect(await c.searchSessions("nimb us")).toEqual([{ sessionId: "s1", title: "Trip", snippet: ">>>nimbus<<<", role: "user", lastActive: 1700000000 }]);
    expect(req.mock.calls[0]![1]).toBe("/u/api/sessions/search?q=nimb%20us&limit=20");
    req.mockResolvedValueOnce({ processes: [{ id: "p1", sessionId: "s1", command: "npm run dev", startedAt: null }, { id: 3 }] });
    expect(await c.backgroundProcesses()).toEqual([{ id: "p1", sessionId: "s1", command: "npm run dev", startedAt: null }]);
    expect(req.mock.calls[1]![1]).toBe("/u/hermes-cloud/background");
  });
});
