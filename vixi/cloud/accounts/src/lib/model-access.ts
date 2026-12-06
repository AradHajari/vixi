import { getDb } from "@/db";
import { ApiError, type ApiUser } from "./api";
import { getInstanceForUser, planForUser } from "./instances";
import { requestSync } from "./jobs";
import { logger } from "./logger";
import { ensureModelKey, getModelKeyAdmin, rotateModelKey } from "./model-keys";
import { describeModel, effectivePlan, type PlanId } from "./plans";
import { usageFor } from "./usage";

/**
 * Model access for a local desktop agent (`/api/me/model-access`): the user's LiteLLM virtual key
 * and the public OpenAI-compatible proxy URL. The key is the same one the cloud agent uses, with
 * the same plan models and daily allowance; the master key never leaves the server.
 */

export interface ModelAccess {
  baseUrl: string;
  apiKey: string;
  models: { id: string; label: string; tier: "best" | "fast" }[];
  defaultModel: string;
  plan: PlanId;
  allowance: { dailyUsd: number; spentTodayUsd: number | null; remainingUsd: number | null; resetsAt: string | null };
}

function publicModelsUrl(): string {
  const url = process.env.VIXI_MODELS_PUBLIC_URL?.trim();
  if (!url) throw new ApiError(503, "model_access_disabled", "Model access isn't set up on this server.");
  return url.replace(/\/$/, "");
}

function requireBearer(u: ApiUser): void {
  // A key-returning endpoint is for the desktop app's OAuth token, never a browser cookie.
  if (u.via !== "bearer") throw new ApiError(401, "bearer_required", "Use an access token from the Vixi desktop sign-in.");
  if (!u.emailVerified) throw new ApiError(403, "email_unverified", "Confirm your email address first.");
}

async function build(u: ApiUser, key: string, planId: PlanId): Promise<ModelAccess> {
  const plan = effectivePlan(planId, { dailyUsd: process.env.VIXI_PLAN_DAILY_USD, models: process.env.VIXI_PLAN_MODELS });
  let allowance: ModelAccess["allowance"] = { dailyUsd: plan.dailyUsd, spentTodayUsd: null, remainingUsd: null, resetsAt: null };
  try {
    const usage = await usageFor(u.id, planId);
    allowance = { dailyUsd: usage.dailyAllowanceUsd, spentTodayUsd: usage.spentTodayUsd, remainingUsd: usage.remainingUsd, resetsAt: usage.resetsAt };
  } catch (err) {
    logger.warn({ err, userId: u.id }, "model-access: spend lookup failed; returning the allowance only");
  }
  return {
    baseUrl: publicModelsUrl(),
    apiKey: key,
    models: plan.models.map(describeModel),
    defaultModel: plan.defaultModel,
    plan: planId,
    allowance,
  };
}

export async function getModelAccess(u: ApiUser): Promise<ModelAccess> {
  requireBearer(u);
  publicModelsUrl();
  const planId = await planForUser(u.id);
  const plan = effectivePlan(planId, { dailyUsd: process.env.VIXI_PLAN_DAILY_USD, models: process.env.VIXI_PLAN_MODELS });
  const { key, minted } = await ensureModelKey(getDb(), getModelKeyAdmin(), u.id, plan);
  if (minted && (await getInstanceForUser(u.id))) {
    // The cloud agent was holding a key LiteLLM no longer knows; give it the new one.
    await requestSync(u.id, "model-key-minted");
  }
  return build(u, key, planId);
}

export async function rotateModelAccess(u: ApiUser): Promise<ModelAccess> {
  requireBearer(u);
  publicModelsUrl();
  const planId = await planForUser(u.id);
  const plan = effectivePlan(planId, { dailyUsd: process.env.VIXI_PLAN_DAILY_USD, models: process.env.VIXI_PLAN_MODELS });
  const key = await rotateModelKey(getDb(), getModelKeyAdmin(), u.id, plan);
  logger.info({ userId: u.id }, "model-access: key rotated");
  if (await getInstanceForUser(u.id)) await requestSync(u.id, "model-key-rotated");
  return build(u, key, planId);
}
