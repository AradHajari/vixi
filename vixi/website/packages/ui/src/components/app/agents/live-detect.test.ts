import { describe, expect, it } from "vitest";
import { withLiveDetect } from "./api";
import type { AgentInfo, AgentsApi } from "./types";

const info = (id: string, over: Partial<AgentInfo> = {}): AgentInfo => ({ id, installed: false, version: null, loggedIn: false, auth: null, plan: null, connect: [], keySet: false, enabled: true, check: { state: "none", at: null, ms: null, message: null }, computerName: null, installHint: null, ...over } as AgentInfo);
const base = (list: AgentInfo[]): AgentsApi => ({ list: async () => list, usage: async () => [], connect: async () => undefined, setKey: async () => undefined, clearKey: async () => undefined, check: async () => ({ ok: true, ms: 1, message: null }), setEnabled: async () => undefined } as unknown as AgentsApi);

describe("withLiveDetect", () => {
  it("overlays what the computer says now on control's cached copy", async () => {
    const api = withLiveDetect(base([info("claude_code"), info("codex", { installed: true })]), async () => ({ claude_code: { installed: true, loggedIn: true, plan: "Max", version: "2.1.3" } }));
    const [a, b] = await api.list();
    expect(a).toMatchObject({ installed: true, loggedIn: true, plan: "Max", version: "2.1.3" });
    expect(b!.installed).toBe(true);   // not answered live: control's copy stays
  });
  it("keeps control's copy when the computer does not answer", async () => {
    const api = withLiveDetect(base([info("claude_code")]), async () => { throw new Error("no bridge"); });
    expect((await api.list())[0]!.installed).toBe(false);
  });
});
