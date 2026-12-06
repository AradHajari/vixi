import { describe, expect, it } from "vitest";
import { cardState, formatCost, formatTokens, headlineWindow, isAllowed, notReported, togglePolicy, type Policy } from "./logic";
import type { AgentInfo, AgentUsage } from "./types";

const base: AgentInfo = { id: "claude-code", installed: true, version: "2.1.0", loggedIn: true, auth: "subscription", plan: "Max", connect: ["cli_login", "api_key"], keySet: false, enabled: true, check: { state: "never", at: null, ms: null, message: null }, computerName: "MacBook", installHint: null };
const ALL = ["hermes", "claude-code", "codex"] as const;

describe("cardState", () => {
  it("is green only after a passed check", () => {
    expect(cardState(base, false)).toBe("unverified");
    expect(cardState({ ...base, check: { ...base.check, state: "ok" } }, false)).toBe("working");
    expect(cardState({ ...base, check: { ...base.check, state: "failed" } }, false)).toBe("failed");
  });
  it("orders missing, off, needs login, checking", () => {
    expect(cardState({ ...base, installed: false }, false)).toBe("missing");
    expect(cardState({ ...base, enabled: false }, false)).toBe("off");
    expect(cardState({ ...base, loggedIn: false }, false)).toBe("needs_login");
    expect(cardState({ ...base, loggedIn: false, keySet: true }, false)).toBe("unverified");
    expect(cardState(base, true)).toBe("checking");
  });
  it("Vixi's own agent needs no install or login", () => {
    expect(cardState({ ...base, id: "hermes", installed: false, loggedIn: false, connect: ["none"] }, false)).toBe("unverified");
  });
});

describe("togglePolicy", () => {
  const all: Policy = { allow: null, defaultAgent: "hermes", defaultModel: null };
  it("turning one off lists the others", () => {
    expect(togglePolicy(all, "codex", false, [...ALL])).toEqual({ allow: ["hermes", "claude-code"] });
  });
  it("turning everything back on returns to null", () => {
    expect(togglePolicy({ ...all, allow: ["hermes", "claude-code"] }, "codex", true, [...ALL])).toEqual({ allow: null });
  });
  it("turning the default off falls back to Vixi", () => {
    expect(togglePolicy({ ...all, defaultAgent: "codex" }, "codex", false, [...ALL])).toEqual({ allow: ["hermes", "claude-code"], defaultAgent: "hermes" });
  });
  it("isAllowed", () => {
    expect(isAllowed(all, "codex")).toBe(true);
    expect(isAllowed({ ...all, allow: [] }, "codex")).toBe(false);
  });
});

describe("usage", () => {
  const u: AgentUsage = { agent: "claude-code", plan: "Max", source: "provider", windows: [{ window: "7d", utilization: 0.4, resetsAt: null, status: "ok" }, { window: "5h", utilization: 0.9, resetsAt: null, status: "warning" }, { window: "x", utilization: null, resetsAt: null, status: "ok" }], session: null, week: null, month: null, byProject: [], syncedAt: null };
  it("headline is the fullest reported window", () => expect(headlineWindow(u)?.window).toBe("5h"));
  it("a limited window wins", () => expect(headlineWindow({ ...u, windows: [...u.windows, { window: "7d", utilization: 0.1, resetsAt: null, status: "limited" }] })?.status).toBe("limited"));
  it("not reported", () => { expect(notReported({ ...u, source: "counted" })).toBe(true); expect(notReported(u)).toBe(false); expect(notReported(undefined)).toBe(true); });
  it("formats", () => { expect(formatTokens(1234)).toBe("1.2k"); expect(formatTokens(2_500_000)).toBe("2.5M"); expect(formatCost(0.004)).toBe("<$0.01"); expect(formatCost(12.5)).toBe("$12.50"); });
});

describe("withHostKeys (desktop: keys go to this computer, never to control)", () => {
  it("routes key calls to the Host, overlays keySet and the local test result, and flags keysHere", async () => {
    const { withHostKeys } = await import("./api");
    const calls: string[] = [];
    const http = { list: async () => [base], usage: async () => [], connect: async () => undefined, setKey: async () => { throw new Error("must not reach control"); }, clearKey: async () => undefined, check: async () => { throw new Error("no"); }, setEnabled: async () => undefined };
    const host = {
      list: async () => ({ "claude-code": true }),
      set: async (a: string, k: string) => { calls.push(`set:${a}:${k.length}`); },
      clear: async (a: string) => { calls.push(`clear:${a}`); },
      check: async () => ({ ok: false, ms: null, message: "bad key" }),
    };
    const api = withHostKeys(http, host);
    expect(api.keysHere).toBe(true);
    await api.setKey("claude-code", "sk-x");
    expect(calls).toEqual(["set:claude-code:4"]);
    expect((await api.list())[0]!.keySet).toBe(true);
    await api.check("claude-code");
    const a = (await api.list())[0]!;
    expect(a.check.state).toBe("failed");
    expect(a.check.message).toBe("bad key");
    await api.clearKey("claude-code");
    expect((await api.list())[0]!.check.state).toBe("never");
  });
});
