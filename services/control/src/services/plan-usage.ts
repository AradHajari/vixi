// Where a person stands against their plan's daily AI allowance (docs/BILLING.md "Plan usage limits", QA-014).
//
// Truth: the person's model key in LiteLLM, which carries the allowance as its budget (litellm.ts keyEntitlements) and
// refuses every model call past it, so its window (spend, cap, reset time) is exactly what is enforced. A key that is not
// on a plan budget yet (the 0078 re-issue is pending, or no proxy is configured) is measured from the usage ledger over
// the same window LiteLLM uses for a "1d" budget (today in UTC, resetting at the next 00:00 UTC) against the plan's
// allowance. An org seat is paid from the organization's pooled credits instead.
import { planUsage, planUsageDisplay, type PlanUsage } from "@hermes/protocol";
import { and, eq, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { usageEvents } from "../db/schema";
import { cadRates, FX_CACHE_KEY } from "./fx";
import { keyBudget, planLimitUsd } from "./litellm";
import { effectivePlan, modelGrant } from "./plan";

const DAY_MS = 86_400_000;

/** Start of today in UTC (ms): LiteLLM resets a "1d" key budget at 00:00 UTC. */
export const utcDayStart = (now: number) => Math.floor(now / DAY_MS) * DAY_MS;

async function ledgerTodayUsd(ctx: Ctx, userId: string, since: number): Promise<number> {
  const [r] = await ctx.db.select({ c: sql<number>`coalesce(sum(${usageEvents.costMicros}), 0)::float8` }).from(usageEvents)
    .where(and(eq(usageEvents.userId, userId), sql`${usageEvents.occurredAt} >= ${new Date(since).toISOString()}::timestamptz`));
  return (r?.c ?? 0) / 1e6;
}

export async function planUsageFor(ctx: Ctx, userId: string): Promise<PlanUsage> {
  const now = ctx.clock.now();
  const [plan, grant] = await Promise.all([effectivePlan(ctx.db, userId, now), modelGrant(ctx.db, userId, now)]);
  if (grant.orgId) return planUsage({ plan, scope: "organization", limitUsd: null, usedUsd: 0, resetsAt: null, now });
  const key = await keyBudget(ctx, userId).catch(() => null);
  if (key && key.maxBudget !== null) {
    return planUsage({ plan, scope: "plan", limitUsd: key.maxBudget, usedUsd: key.spend, resetsAt: key.resetsAt, now });
  }
  const day = utcDayStart(now);
  return planUsage({ plan, scope: "plan", limitUsd: planLimitUsd(ctx, plan), usedUsd: await ledgerTodayUsd(ctx, userId, day),
    resetsAt: new Date(day + DAY_MS).toISOString(), now });
}

/**
 * The allowance in the money Settings → Usage shows (S7: "CA$0.48 of CA$0.69 left"): CAD at the Bank of Canada rate
 * (cached 6 h), or USD when the rate is unavailable. Only the app's read adds it; the instance's send path never waits on FX.
 */
export async function withDisplayMoney(ctx: Ctx, u: PlanUsage, waitMs = FX_DISPLAY_WAIT_MS): Promise<PlanUsage> {
  if (u.limitUsd === null) return u;
  let currency: "CAD" | "USD" = "USD";
  let rate = 1;
  const r = await displayUsdRate(ctx, waitMs);
  if (r) { currency = "CAD"; rate = r; }
  const display = planUsageDisplay(u, currency, rate);
  return display ? { ...u, display } : u;
}

/** How long Settings → Usage waits for a cold Bank of Canada fetch (about 1.5 s measured) before showing USD. */
export const FX_DISPLAY_WAIT_MS = 3000;
/** Set for 5 min after a failed or slow rate fetch, so every Usage load doesn't wait again while the source is down. */
export const FX_DISPLAY_DOWN_KEY = `${FX_CACHE_KEY}:display-down`;
const FX_DISPLAY_DOWN_S = 300;

/**
 * CAD per USD for display, or null (show USD). A cached rate answers at once. A cold fetch gets `waitMs`; past that, or
 * on failure, the page shows USD and the miss is remembered for 5 min (cadRates only caches successes, and its fetch can
 * take 8 s). A slow fetch that later succeeds still fills the rate cache for the next load.
 */
async function displayUsdRate(ctx: Ctx, waitMs: number): Promise<number | null> {
  // A cached rate wins even while the miss marker is set: a slow fetch that finished after the wait filled it.
  const [cached, down] = await Promise.all([ctx.redis.get(FX_CACHE_KEY).catch(() => null), ctx.redis.get(FX_DISPLAY_DOWN_KEY).catch(() => null)]);
  const hit = cached ? Number((JSON.parse(cached) as Record<string, number>).USD) : NaN;
  if (hit > 0) return hit;
  if (down) return null;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((res) => { timer = setTimeout(() => res(null), waitMs); });
  const got = cadRates(ctx).then((x) => x.USD ?? null, () => null);
  const r = await Promise.race([got, late]).finally(() => clearTimeout(timer));
  if (r && r > 0) return r;
  await ctx.redis.set(FX_DISPLAY_DOWN_KEY, "1", "EX", FX_DISPLAY_DOWN_S).catch(() => undefined);
  return null;
}
