import { getDb, type Db } from "@/db";
import { planForUser } from "./instances";
import { planUnderPolicy, type Policy } from "./org-policy";
import { membershipOf, orgSettingsFor, policyOf, type Membership } from "./orgs";
import { effectivePlan, type EffectivePlan, type PlanId } from "./plans";

export interface UserPlan {
  planId: PlanId;
  /** The plan with deployment overrides and the organization's model policy applied. */
  plan: EffectivePlan;
  membership: Membership | null;
  policy: Policy | null;
}

/**
 * What a user's model key and agent are configured for. One place, so the cloud agent (provisioner)
 * and a desktop agent (`/api/me/model-access`) always ask LiteLLM for the same key settings.
 */
export async function userPlan(
  userId: string,
  overrides: { dailyUsd?: string | undefined; models?: string | undefined } = {
    dailyUsd: process.env.VIXI_PLAN_DAILY_USD,
    models: process.env.VIXI_PLAN_MODELS,
  },
  db: Db = getDb(),
): Promise<UserPlan> {
  const planId = await planForUser(userId, db);
  const membership = await membershipOf(userId, db);
  const policy = membership ? policyOf(await orgSettingsFor(membership.orgId, db)) : null;
  return { planId, plan: planUnderPolicy(effectivePlan(planId, overrides), policy), membership, policy };
}
