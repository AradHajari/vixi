// Personal always-on agents client (docs/AGENTS.md). Types are the @hermes/protocol DTOs (packages/protocol/src/user-agents.ts).
// Every method maps to one public control endpoint. Realtime: `agent.changed {id, deleted?}` (refetch that agent), and
// `automation.run {agentId}` for its wake-ups.
import type { AgentActivityDto, NeedsYouDto, UserAgentDto, UserAgentInput } from "@hermes/protocol";

export type {
  AgentActivityDto, AgentChangedBody, AgentLiveRun, AgentMode, AgentNeedsYou, AgentState, AgentStatus, AgentWakeKind, NeedsYouDto, UserAgentDto, UserAgentInput,
} from "@hermes/protocol";
export { AGENT_CHECKIN_CHOICES, AGENT_DEFAULTS, AGENT_INSTRUCTIONS_MAX, AGENT_LIMITS, AGENT_MEMORY_MAX, AGENT_MODES, AGENT_STATUSES, AGENT_WAKE_KINDS } from "@hermes/protocol";

type Req = <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
const enc = encodeURIComponent;
function list<T>(v: unknown, key: string): T[] {
  if (Array.isArray(v)) return v as T[];
  const w = v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined;
  return Array.isArray(w) ? (w as T[]) : [];
}
export type UserAgentPatchInput = Partial<Omit<UserAgentInput, "paused">>;

export class UserAgentsApi {
  constructor(private req: Req) {}

  async list() { return list<UserAgentDto>(await this.req("/v1/user-agents"), "agents"); }
  get(id: string) { return this.req<UserAgentDto>(`/v1/user-agents/${enc(id)}`); }
  create(input: UserAgentInput) { return this.req<UserAgentDto>("/v1/user-agents", { method: "POST", json: input }); }
  update(id: string, patch: UserAgentPatchInput) { return this.req<UserAgentDto>(`/v1/user-agents/${enc(id)}`, { method: "PATCH", json: patch }); }
  /** Deletes the agent: its live runs stop, its routines are deleted, its open tasks go back to the person. */
  remove(id: string) { return this.req<{ ok: true }>(`/v1/user-agents/${enc(id)}`, { method: "DELETE" }); }
  /** Pause stops everything: live runs are cancelled, check-ins and routines are held, tasks wait. */
  pause(id: string) { return this.req<UserAgentDto>(`/v1/user-agents/${enc(id)}/pause`, { method: "POST", json: {} }); }
  resume(id: string) { return this.req<UserAgentDto>(`/v1/user-agents/${enc(id)}/resume`, { method: "POST", json: {} }); }
  /** Wake it now. With `message` the run is that request; without, a check-in. Answers the queued activity row. */
  wake(id: string, message?: string) { return this.req<AgentActivityDto>(`/v1/user-agents/${enc(id)}/run`, { method: "POST", json: message ? { message } : {} }); }
  /** Stops whatever the agent is doing right now (it stays active). */
  stop(id: string) { return this.req<{ cancelled: number }>(`/v1/user-agents/${enc(id)}/stop`, { method: "POST", json: {} }); }
  /** Its wake-ups, newest first: check-ins, tasks, messages and routine runs. */
  async activity(id: string, limit = 50) { return list<AgentActivityDto>(await this.req(`/v1/user-agents/${enc(id)}/activity?limit=${limit}`), "activity"); }
  /** Everything waiting for the person, across agents and automations. */
  async needsYou() { return list<NeedsYouDto>(await this.req("/v1/needs-you"), "items"); }
}
