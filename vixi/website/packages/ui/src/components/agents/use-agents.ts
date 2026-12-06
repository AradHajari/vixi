"use client";
// The live list of the person's agents: one store per signed-in account (module singleton), refetched on realtime frames
// (`agent.changed`, an agent's `automation.run`, `todo.changed` for the open-task counts), debounced. Read by the Agents
// pages and by the Tasks owner picker. Contract: docs/AGENTS.md §3 (the export shape below is what other lanes import).
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { HermesClient, UserAgentDto } from "@hermes/client";
import { useApp } from "../app/app-root";

export interface AgentsState { agents: UserAgentDto[]; loaded: boolean; error: string | null }
const EMPTY: AgentsState = { agents: [], loaded: false, error: null };

export class AgentsStore {
  state: AgentsState = EMPTY;
  private subs = new Set<() => void>();
  private inflight: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by every local write (upsert / remove): a list that was asked for before one is older than what is shown. */
  private rev = 0;

  constructor(public client: HermesClient, public uid: string) {}

  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  get = () => this.state;
  private set(next: AgentsState) { this.state = next; for (const f of this.subs) f(); }

  /** Loads the list (once at a time). `force` refetches even when loaded. */
  load(force = false): Promise<void> {
    if (this.state.loaded && !force) return Promise.resolve();
    if (this.inflight) return this.inflight;
    const rev = this.rev;
    let stale = false;
    this.inflight = this.client.agents.list()
      // A save answered while this list was on its way: the list may predate it, so it is dropped and asked for again.
      .then((agents) => { if (rev === this.rev) this.set({ agents, loaded: true, error: null }); else stale = true; })
      .catch((e: unknown) => this.set({ ...this.state, loaded: true, error: e instanceof Error ? e.message : String(e) }))
      .finally(() => { this.inflight = null; if (stale) void this.load(true); });
    return this.inflight;
  }
  /** Puts one agent in the list (the answer of a create / update / pause / resume). */
  upsert(a: UserAgentDto) {
    this.rev++;
    const i = this.state.agents.findIndex((x) => x.id === a.id);
    const agents = i < 0 ? [...this.state.agents, a] : this.state.agents.map((x) => (x.id === a.id ? a : x));
    this.set({ ...this.state, agents });
  }
  remove(id: string) { this.rev++; this.set({ ...this.state, agents: this.state.agents.filter((x) => x.id !== id) }); }
  /** A burst of frames is one request. */
  refreshSoon(ms = 400) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.load(true); }, ms);
  }
  onFrame(kind: string, body: unknown) {
    const b = (body && typeof body === "object" ? body : {}) as { id?: string; deleted?: boolean; agentId?: string | null };
    if (kind === "agent.changed") { if (b.deleted && b.id) this.remove(b.id); else this.refreshSoon(200); }
    else if (kind === "automation.run") { if (b.agentId) this.refreshSoon(); }
    else if (kind === "todo.changed" && this.state.agents.length) this.refreshSoon(900);
  }
}

let current: AgentsStore | null = null;
export function agentsStoreFor(client: HermesClient, uid: string): AgentsStore {
  if (!current || current.uid !== uid || current.client !== client) current = new AgentsStore(client, uid);
  return current;
}
/** Sign-out: the next account starts clean. */
export function resetAgentsStore() { current = null; }

/** The person's agents, loaded on first use and kept live. */
export function useAgents(): AgentsState & { store: AgentsStore; byId: (id: string | null | undefined) => UserAgentDto | undefined } {
  const { client, user, onEvent, onReconnect } = useApp();
  const store = useMemo(() => agentsStoreFor(client, user.id), [client, user.id]);
  const state = useSyncExternalStore(store.subscribe, store.get, () => EMPTY);
  useEffect(() => {
    void store.load();
    const kinds = ["agent.changed", "automation.run", "todo.changed"];
    const offs = kinds.map((k) => onEvent(k, (b) => store.onFrame(k, b)));
    // Frames sent while the socket was down are lost: read the roster again.
    const offRe = onReconnect(() => store.refreshSoon(0));
    return () => { offs.forEach((o) => o()); offRe(); };
  }, [store, onEvent, onReconnect]);
  const byId = useMemo(() => { const m = new Map(state.agents.map((a) => [a.id, a])); return (id: string | null | undefined) => (id ? m.get(id) : undefined); }, [state.agents]);
  return { ...state, store, byId };
}
