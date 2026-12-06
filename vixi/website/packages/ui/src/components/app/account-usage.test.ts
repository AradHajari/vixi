import { describe, expect, it } from "vitest";
import { metersToUsage, resetWhen, usageRows, usageTone } from "./account-usage-logic";
import { withLiveUsage } from "./agents/api";
import type { AgentInfo, AgentUsage, AgentsApi } from "./agents/types";

const info = (id: string, o: Partial<AgentInfo> = {}) => ({ id, installed: true, version: null, loggedIn: true, auth: "subscription", plan: null, connect: [], keySet: false, enabled: true, check: { state: "ok", at: null, ms: null, message: null }, computerName: null, installHint: null, ...o }) as AgentInfo;
const mkUsage = (agent: string, windows: AgentUsage["windows"], source: AgentUsage["source"] = "provider") => ({ agent, plan: null, source, windows, session: null, week: null, month: null, byProject: [], syncedAt: null }) as AgentUsage;

describe("usageTone", () => {
  it("is neutral under 70, warn from 70 to 90, danger above 90 or when limited", () => {
    expect(usageTone(0.69)).toBeUndefined();
    expect(usageTone(0.7)).toBe("warn");
    expect(usageTone(0.9)).toBe("warn");
    expect(usageTone(0.91)).toBe("danger");
    expect(usageTone(0.2, true)).toBe("danger");
  });
});

describe("usageRows", () => {
  const agents = [info("hermes"), info("claude-code"), info("codex", { loggedIn: false }), info("cursor"), info("antigravity", { installed: false })];
  it("picks the tightest window and says not reported where the provider gives no number", () => {
    const usage = [mkUsage("claude-code", [{ window: "5h", utilization: 0.3, resetsAt: null, status: "ok" }, { window: "7d", utilization: 0.77, resetsAt: "2030-01-01T00:00:00Z", status: "ok" }]), mkUsage("cursor", [], "none")];
    const rows = usageRows(agents, usage, null);
    expect(rows.map((r) => r.agent)).toEqual(["claude-code", "cursor"]);   // codex not signed in, antigravity not installed
    expect(rows[0]).toMatchObject({ pct: 77, window: "7d", tone: "warn" });
    expect(rows[1]).toMatchObject({ pct: null, window: null });
  });
  it("a limited window wins over a fuller one; counted-only usage is not a number", () => {
    const r = usageRows([info("claude-code"), info("opencode")], [mkUsage("claude-code", [{ window: "5h", utilization: 0.5, resetsAt: null, status: "limited" }, { window: "7d", utilization: 0.6, resetsAt: null, status: "ok" }]), mkUsage("opencode", [{ window: "x", utilization: 0.4, resetsAt: null, status: "ok" }], "counted")], null);
    expect(r[0]).toMatchObject({ window: "5h", tone: "danger" });
    expect(r[1]!.pct).toBeNull();
  });
  it("Vixi first from the plan, links to usage; no plan number means no Vixi row", () => {
    expect(usageRows([], [], { fraction: 0.42, resetsAt: null })[0]).toMatchObject({ agent: "hermes", pct: 42, href: "/app/settings#usage" });
    expect(usageRows([], [], { fraction: null, resetsAt: null })).toEqual([]);
  });
  it("is empty (section hidden) when nothing is connected, or when nothing loaded", () => {
    expect(usageRows([info("codex", { loggedIn: false })], [], null)).toEqual([]);
    expect(usageRows(null, null, null)).toEqual([]);
  });
});

describe("resetWhen", () => {
  const now = Date.parse("2026-11-23T12:00:00Z");
  it("counts hours and minutes within a day, a date after", () => {
    expect(resetWhen("2026-11-23T14:10:00Z", now)).toEqual({ kind: "in", h: 2, m: 10 });
    expect(resetWhen("2026-11-26T15:00:00Z", now)?.kind).toBe("at");
    expect(resetWhen("2026-11-23T11:00:00Z", now)).toBeNull();
    expect(resetWhen(null, now)).toBeNull();
  });
});

describe("live usage from the computer", () => {
  it("maps node meters and overlays control's copy; keeps control when the computer is silent", async () => {
    expect(metersToUsage([{ agent: "claude-code", windows: [{ id: "7d", usedFraction: 0.77, resetsAt: null, status: "ok" }] }, { agent: "byok:x" }, { agent: "cursor", windows: [] }]).map((u) => [u.agent, u.source])).toEqual([["claude-code", "cli"], ["cursor", "none"]]);
    const base = { usage: async () => [mkUsage("codex", []), mkUsage("claude-code", [])] } as unknown as AgentsApi;
    const live = await withLiveUsage(base, async () => [{ agent: "claude-code", windows: [{ id: "7d", usedFraction: 0.5, resetsAt: null }] }]).usage();
    expect(live.map((u) => u.agent).sort()).toEqual(["claude-code", "codex"]);
    expect(live.find((u) => u.agent === "claude-code")!.windows[0]!.utilization).toBe(0.5);
    expect((await withLiveUsage(base, async () => { throw new Error("x"); }).usage()).length).toBe(2);
  });
});
