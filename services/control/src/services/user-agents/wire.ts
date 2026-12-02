// Runtime wiring of personal agents into the automation engine and the todo service (hooks, so there is no import cycle).
// Called from route registration and the job runner. Idempotent.
import type { Ctx } from "../../context";
import { setRunHook } from "../automations/engine";
import { setAgentRunHooks } from "../automations/run";
import { setTaskRunner } from "../todos";
import { runGuard, setAgentHooks } from "./index";
import { agentPrompt } from "./prompt";
import { cancelTask, onRun, startTask, startWaiting, sweepTasks } from "./tasks";

let wired = false;
export function wireUserAgents() {
  if (wired) return;
  wired = true;
  setAgentRunHooks({ guard: runGuard, prompt: agentPrompt });
  setRunHook(onRun);
  setTaskRunner({ start: (ctx, row, o) => startTask(ctx, row, o), cancel: cancelTask });
  setAgentHooks({ startWaiting });
}
/** Minutely (reaper): waiting tasks whose day came, whose agent was resumed, or whose start got lost. */
export async function userAgentsMinutely(ctx: Ctx) {
  wireUserAgents();
  await sweepTasks(ctx);
}
