import { z } from "zod";
import { MODEL_INFO, type EffectivePlan } from "./plans";

/**
 * Organization policy for members' cloud agents. Every field maps onto an upstream setting that the
 * agent image pins in its managed scope (`/etc/hermes/config.yaml`, root-owned, so the member's
 * agent cannot change it):
 *
 * | Policy | Upstream key | Effect |
 * |---|---|---|
 * | `allowedModels` | `providers.vixi.models` (and the LiteLLM key's model list) | Members can pick only these; enforced by the model proxy too |
 * | `approvalFloor` | `approvals.mode` | `manual` > `smart` > `off`: a member's own mode is kept when it is at least as strict |
 * | `disabledToolsets` | `agent.disabled_toolsets` | Added to the member's own list; upstream drops these tools last |
 *
 * Nothing here gives an admin access to a member's agent: policy flows one way, into the agent.
 */

/** Upstream's configurable toolsets (tools/toolsets.py CONFIGURABLE_TOOLSETS), with plain labels. */
export const TOOLSETS: readonly { id: string; label: string }[] = [
  { id: "web", label: "Web search and reading" },
  { id: "browser", label: "Browser automation" },
  { id: "terminal", label: "Terminal and processes" },
  { id: "file", label: "File operations" },
  { id: "code_execution", label: "Code execution" },
  { id: "vision", label: "Image analysis" },
  { id: "image_gen", label: "Image generation" },
  { id: "video_gen", label: "Video generation" },
  { id: "tts", label: "Text to speech" },
  { id: "skills", label: "Skills" },
  { id: "memory", label: "Memory" },
  { id: "session_search", label: "Session search" },
  { id: "connections", label: "Connections" },
  { id: "delegation", label: "Task delegation" },
  { id: "cronjob", label: "Scheduled jobs" },
  { id: "computer_use", label: "Computer use" },
];

const TOOLSET_IDS = new Set(TOOLSETS.map((t) => t.id));

export const APPROVAL_FLOORS = ["", "smart", "manual"] as const;
export type ApprovalFloor = (typeof APPROVAL_FLOORS)[number];

export const PolicyInput = z.object({
  allowedModels: z
    .array(z.string())
    .max(20)
    .refine((ms) => ms.every((m) => m in MODEL_INFO), "unknown model")
    .transform((ms) => [...new Set(ms)].sort()),
  approvalFloor: z.enum(APPROVAL_FLOORS),
  disabledToolsets: z
    .array(z.string())
    .max(TOOLSETS.length)
    .refine((ts) => ts.every((t) => TOOLSET_IDS.has(t)), "unknown toolset")
    .transform((ts) => [...new Set(ts)].sort()),
});
export type Policy = z.infer<typeof PolicyInput>;

export const EMPTY_POLICY: Policy = { allowedModels: [], approvalFloor: "", disabledToolsets: [] };

/**
 * The plan with the organization's model allowance applied. When the policy names models but none
 * of them is in the member's plan, the member keeps only the plan's default: an organization can
 * narrow what a plan gives, never widen it.
 */
export function planUnderPolicy(plan: EffectivePlan, policy: Pick<Policy, "allowedModels"> | null): EffectivePlan {
  if (!policy || policy.allowedModels.length === 0) return plan;
  const allowed = plan.models.filter((m) => policy.allowedModels.includes(m));
  if (allowed.length === 0) return { ...plan, models: [plan.defaultModel] };
  const defaultModel = allowed.includes(plan.defaultModel) ? plan.defaultModel : (allowed[0] as string);
  return { ...plan, models: allowed, defaultModel };
}

/**
 * What an agent container receives as `VIXI_ORG_POLICY` (JSON). `skillsDir` is where the
 * organization's team skills are mounted read-only, when it has a shared volume.
 */
export interface AgentPolicy {
  org: string;
  approvalFloor: ApprovalFloor;
  disabledToolsets: string[];
  skillsDir: string | null;
}

export function agentPolicy(orgName: string, policy: Policy, skillsDir: string | null): AgentPolicy {
  return { org: orgName, approvalFloor: policy.approvalFloor, disabledToolsets: policy.disabledToolsets, skillsDir };
}
