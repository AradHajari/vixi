// Personal always-on agents ("Agents" in the app). Contract: docs/AGENTS.md.
// A named agent of one person: its own role, instructions, memory, check-ins, routines (automations with `agentId`) and
// tasks (todos with `agentId`). Every wake-up is an automation run (services/control/src/services/automations), so
// retries, catch-up, Stop, needs-you and quiet hours are the engine's. Not the organization's AI teammates (work.ts).
import { z } from "zod";
import { partialPatch } from "./partial.ts";
import type { AutomationRunDto } from "./time.ts";

const Id = z.string().min(1).max(80);
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const AGENT_STATES = ["active", "paused"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
/** The approval mode every run of the agent gets (the chat modes: Ask every time / Smart / Auto). */
export const AGENT_MODES = ["manual", "smart", "auto"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];
/** What the roster shows. Derived by control: paused > needs_you > working > idle. */
export const AGENT_STATUSES = ["working", "needs_you", "idle", "paused"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];
/** Why an agent woke up (`automation_runs.reason.source` of its runs, normalised). */
export const AGENT_WAKE_KINDS = ["checkin", "task", "message", "routine", "manual"] as const;
export type AgentWakeKind = (typeof AGENT_WAKE_KINDS)[number];

/** Check-in choices in minutes (null = off). The agent wakes on its own this often, in the daytime only (07:00-22:59 local). */
export const AGENT_CHECKIN_CHOICES = [30, 60, 240, 1440] as const;
export const AGENT_DEFAULTS = { mode: "smart" as AgentMode, checkinMin: 240 as number | null, dailyRuns: 24, emoji: "🤖" } as const;
export const AGENT_MEMORY_MAX = 20_000;
export const AGENT_INSTRUCTIONS_MAX = 8_000;
/** Plan limits (control enforces): how many agents, the highest daily run cap, the shortest check-in. */
export const AGENT_LIMITS = { free: { agents: 1, dailyRunsMax: 12, checkinMin: 240 }, paid: { agents: 10, dailyRunsMax: 200, checkinMin: 30 } } as const;

export interface AgentLiveRun { runId: string; automationId: string; sessionId: string | null; kind: AgentWakeKind; title: string; startedAt: string }
export interface AgentNeedsYou { runId: string; automationId: string; sessionId: string | null; question: string; at: string }

export interface UserAgentDto {
  id: string; name: string; emoji: string; color: string | null;
  /** One line under the name ("Watches my inbox"). */
  role: string;
  /** Standing instructions from the person. */
  instructions: string;
  state: AgentState; mode: AgentMode;
  /** Minutes between check-ins; null = it only wakes for tasks, routines and messages. */
  checkinMin: number | null;
  /** Hard cap on runs per local day (every wake counts). Reached = nothing more starts until tomorrow. */
  dailyRuns: number;
  /** Optional spend cap per local day in cents (run cost as the instance reports it). */
  dailyBudgetCents: number | null;
  /** Computer (node id) its computer-use work goes to; null = the cloud computer. */
  node: string | null;
  deliver: "app" | "telegram" | "whatsapp" | "email";
  /** The agent's own notes between runs. The person can read and edit them; the agent appends with agent_manage remember. */
  memory: string; memoryUpdatedAt: string | null; memoryBy: "user" | "agent" | null;

  // ── live summary (computed) ──
  status: AgentStatus;
  liveRun: AgentLiveRun | null;
  needsYou: AgentNeedsYou | null;
  nextWakeAt: string | null; lastActiveAt: string | null; lastSummary: string | null;
  openTasks: number; routines: number;
  runsToday: number; costTodayCents: number;
  /** True when today's run or spend cap is used up. */
  capReached: boolean;
  createdBy: "user" | "agent"; createdAt: string; updatedAt: string;
}

export const UserAgentInput = z.object({
  name: z.string().trim().min(1).max(40),
  emoji: z.string().trim().min(1).max(16).optional(),
  color: Color.nullable().optional(),
  role: z.string().trim().max(200).optional(),
  instructions: z.string().max(AGENT_INSTRUCTIONS_MAX).optional(),
  mode: z.enum(AGENT_MODES).optional(),
  checkinMin: z.union([z.literal(30), z.literal(60), z.literal(240), z.literal(1440)]).nullable().optional(),
  dailyRuns: z.number().int().min(1).max(200).optional(),
  dailyBudgetCents: z.number().int().min(10).max(100_000).nullable().optional(),
  node: z.string().max(120).nullable().optional(),
  deliver: z.enum(["app", "telegram", "whatsapp", "email"]).optional(),
  memory: z.string().max(AGENT_MEMORY_MAX).optional(),
  paused: z.boolean().optional(),
});
export type UserAgentInput = z.infer<typeof UserAgentInput>;
export const UserAgentPatch = partialPatch(UserAgentInput.omit({ paused: true }));
export type UserAgentPatch = z.infer<typeof UserAgentPatch>;

/** POST /v1/user-agents/:id/run: wake it now. With `message` the run is the person's (or another agent's) request. */
export const AgentWakeBody = z.object({ message: z.string().trim().min(1).max(8000).optional() });
/** The agent's own memory write (plugin: agent_manage remember). `append` adds one dated line; `text` replaces everything. */
export const AgentRememberBody = z.object({ append: z.string().trim().min(1).max(2000).optional(), text: z.string().max(AGENT_MEMORY_MAX).optional() })
  .refine((v) => (v.append === undefined) !== (v.text === undefined), "give append or text");

/** One wake-up in the agent's Activity: an automation run plus what it was for. */
export interface AgentActivityDto extends AutomationRunDto {
  kind: AgentWakeKind;
  /** "Check-in", the task's title, the routine's name, or the start of the message. */
  title: string;
  /** The routine (a visible automation) this run belongs to; null for check-ins, tasks and messages. */
  routineId: string | null;
  todoId: string | null;
}

/** Everything waiting for the person, across agents and automations (GET /v1/needs-you). */
export interface NeedsYouDto {
  runId: string; automationId: string; agentId: string | null;
  /** The agent's (or automation's) name and emoji. */
  name: string; emoji: string | null;
  question: string; sessionId: string | null; todoId: string | null; at: string;
}

/** Realtime: `agent.changed` (create / edit / pause / delete, and whenever its live summary changes). */
export interface AgentChangedBody { id: string; deleted?: boolean }

/** Model-facing id or name ("Scout", case-insensitive) of an agent in tool calls. */
export const AgentRef = Id;
