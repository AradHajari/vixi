import type { HermesClient } from "@hermes/client";
import type { Host } from "../../../platform/host";
import { metersToUsage, type NodeMeter } from "../account-usage-logic";
import type { AgentInfo, AgentKey, AgentsApi, AgentUsage, CheckResult, ConnectInfo } from "./types";

/** The real API: control's /v1/coding/agents* routes (qa-archive/software-factory/SETTINGS-AGENTS-API.md). */
export function httpAgentsApi(client: Pick<HermesClient, "request">): AgentsApi {
  const j = <T>(path: string, init?: RequestInit & { json?: unknown }) => client.request<T>("api", path, init);
  return {
    list: async (signal) => (await j<{ agents: AgentInfo[] }>("/v1/coding/agents", { signal })).agents,
    usage: async (projectId, signal) => (await j<{ agents: AgentUsage[] }>(`/v1/coding/usage${projectId ? `?project=${encodeURIComponent(projectId)}` : ""}`, { signal })).agents,
    connect: async (id) => { await j(`/v1/coding/agents/${id}/connect`, { method: "POST", json: {} }); },
    setKey: async (id, key) => { await j(`/v1/coding/agents/${id}/key`, { method: "PUT", json: { key } }); },
    clearKey: async (id) => { await j(`/v1/coding/agents/${id}/key`, { method: "DELETE" }); },
    check: (id: AgentKey) => j<CheckResult>(`/v1/coding/agents/${id}/check`, { method: "POST", json: {} }),
    setEnabled: async (id, enabled) => { await j(`/v1/coding/agents/${id}`, { method: "PATCH", json: { enabled } }); },
  };
}

/**
 * Desktop app: API keys never reach control (it answers 409). The key goes through the Host to this computer's node (Keychain),
 * the verify is a tiny real turn there, and the list shows what this computer knows (key saved, last test) over control's report.
 */
export function withHostKeys(api: AgentsApi, keys: NonNullable<Host["codingKeys"]>): AgentsApi {
  const checked = new Map<AgentKey, CheckResult & { at: string }>();
  return {
    ...api,
    keysHere: true,
    list: async (signal) => {
      const [list, have] = await Promise.all([api.list(signal), keys.list().catch(() => ({} as Record<string, boolean>))]);
      return list.map((a) => {
        const c = checked.get(a.id);
        const keySet = have[a.id] ?? a.keySet;
        return { ...a, keySet, ...(c ? { check: { state: c.ok ? "ok" as const : "failed" as const, at: c.at, ms: c.ms, message: c.ok ? null : c.message } } : {}) };
      });
    },
    setKey: (id, key) => keys.set(id, key),
    clearKey: async (id) => { checked.delete(id); await keys.clear(id); },
    check: async (id) => {
      const r = await keys.check(id);
      checked.set(id, { ...r, at: new Date().toISOString() });
      return r;
    },
  };
}

/** What this computer says about each agent right now (installed, signed in, plan): asked live through the bridge, so a card never
 *  waits for the node's periodic report to control. Anything the computer does not answer keeps control's copy. */
export function withLiveDetect(api: AgentsApi, detect: () => Promise<Record<string, Partial<AgentInfo>> | null>): AgentsApi {
  return {
    ...api,
    list: async (signal) => {
      const [list, live] = await Promise.all([api.list(signal), Promise.race([detect().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 8000))])]);
      if (!live) return list;
      return list.map((a) => {
        const l = live[a.id];
        if (!l) return a;
        return { ...a, installed: l.installed ?? a.installed, loggedIn: l.loggedIn ?? a.loggedIn, version: l.version ?? a.version, plan: l.plan ?? a.plan, auth: l.auth ?? a.auth };
      });
    },
  };
}

/** Desktop app: Sign in starts the tool's own login on this computer through the bridge and answers at once (browser link or the
 *  Terminal command); a node that predates the op falls back to control's queue (it answers within about 15 s). */
export function withLocalConnect(api: AgentsApi, op: (name: string, args: Record<string, unknown>) => Promise<unknown>): AgentsApi {
  return {
    ...api,
    connect: async (id) => {
      try { return (await op("coder.connect", { agent: id })) as ConnectInfo; }
      catch (e) { if (e instanceof Error && /unknown op/i.test(e.message)) return api.connect(id); throw e; }
    },
    openTerminal: async (id) => { await op("coder.open_terminal", { agent: id }); },
  };
}

/** Usage numbers asked live from this computer (`usage.meters` through the bridge), so they are fresh when a menu opens.
 *  Anything the computer does not answer keeps control's copy. */
export function withLiveUsage(api: AgentsApi, meters: () => Promise<NodeMeter[] | null>): AgentsApi {
  return {
    ...api,
    usage: async (projectId, signal) => {
      const [ctl, live] = await Promise.all([api.usage(projectId, signal), Promise.race([meters().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 8000))])]);
      if (!live?.length) return ctl;
      const fresh = metersToUsage(live);
      return [...ctl.filter((u) => !fresh.some((f) => f.agent === u.agent)), ...fresh];
    },
  };
}
