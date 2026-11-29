"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppOptional } from "../app-root";
import { getHost } from "../../../platform/host";
import { useFactoryOptional } from "../code/factory";
import { httpAgentsApi, withHostKeys, withLiveDetect, withLiveUsage, withLocalConnect } from "./api";
import type { NodeMeter } from "../account-usage-logic";
import type { AgentInfo, AgentsApi, AgentUsage } from "./types";

export function useAgentsApi(override?: AgentsApi): AgentsApi {
  const client = useAppOptional()?.client;
  const factory = useFactoryOptional();
  const fx = factory?.fx;
  const computer = !!factory?.computer;
  return useMemo(() => {
    if (override || !client) return override ?? NO_API;
    const keys = getHost().codingKeys;
    const http = httpAgentsApi(client);
    const base = keys ? withHostKeys(http, keys) : http;
    if (!fx || !computer) return base;
    const live = withLiveDetect(base, async () => (await fx.op<{ agents?: Record<string, Partial<AgentInfo>> }>("coder.detect")).agents ?? null);
    const local = fx.bridged ? withLocalConnect(live, (name, args) => fx.op(name, args)) : live;
    return withLiveUsage(local, async () => (await fx.op<{ meters?: NodeMeter[] }>("usage.meters")).meters ?? null);
  }, [client, override, fx, computer]);
}

const NO_API: AgentsApi = { list: async () => [], usage: async () => [], connect: async () => undefined, setKey: async () => undefined, clearKey: async () => undefined, check: async () => ({ ok: false, ms: null, message: null }), setEnabled: async () => undefined };

export type Load<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: T };

function useLoad<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[]) {
  const [v, setV] = useState<Load<T>>({ state: "loading" });
  const [n, setN] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    void fn(ac.signal).then((data) => { if (!ac.signal.aborted) setV({ state: "ready", data }); }, (e: unknown) => { if (!ac.signal.aborted) setV({ state: "error", message: e instanceof Error ? e.message : String(e) }); });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  const reload = useCallback(() => setN((x) => x + 1), []);
  return [v, setV, reload] as const;
}

export function useAgents(api: AgentsApi) {
  return useLoad<AgentInfo[]>((s) => api.list(s), [api]);
}
/** Usage per agent, for the whole account or one project. A failure is not fatal: the meters just say "not reported". */
export function useAgentUsage(api: AgentsApi, projectId?: string) {
  return useLoad<AgentUsage[]>((s) => api.usage(projectId, s), [api, projectId]);
}
