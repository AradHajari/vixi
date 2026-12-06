import { getDb, type Db } from "@/db";
import { readModelKey } from "./model-keys";
import { effectivePlan, type PlanId } from "./plans";

export interface Usage {
  plan: PlanId;
  dailyAllowanceUsd: number;
  spentTodayUsd: number;
  remainingUsd: number;
  resetsAt: string | null;
  models: readonly string[];
}

interface KeyInfo {
  spend?: number;
  budget_reset_at?: string | null;
}

function round(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Allowance and today's spend for a user, read from LiteLLM with the user's own virtual key (a key
 * may read its own info), so this path never uses the LiteLLM master key.
 */
export async function usageFor(
  userId: string,
  plan: PlanId,
  opts: { db?: Db; fetchImpl?: typeof fetch } = {},
): Promise<Usage> {
  const p = effectivePlan(plan, { dailyUsd: process.env.VIXI_PLAN_DAILY_USD, models: process.env.VIXI_PLAN_MODELS });
  const key = await readModelKey(opts.db ?? getDb(), userId);
  let spent = 0;
  let resetsAt: string | null = null;
  if (key) {
    const res = await (opts.fetchImpl ?? fetch)(new URL("/key/info", process.env.LITELLM_URL ?? "http://litellm:4000"), {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`LiteLLM /key/info answered ${res.status}`);
    const body = (await res.json()) as { info?: KeyInfo };
    spent = Number(body.info?.spend ?? 0);
    resetsAt = body.info?.budget_reset_at ?? null;
  }
  return {
    plan,
    dailyAllowanceUsd: p.dailyUsd,
    spentTodayUsd: round(spent),
    remainingUsd: round(Math.max(0, p.dailyUsd - spent)),
    resetsAt,
    models: p.models,
  };
}
