// Applies the plan a person is entitled to (plan.ts) to their settings and model key. In every build, billing or not.
import { hasFeature } from "@hermes/protocol";
import { and, eq, isNull, ne, notLike, or } from "drizzle-orm";
import type { Ctx } from "../context";
import { planState, users } from "../db/schema";
import { writeAudit } from "./audit";
import { syncModelKey } from "./litellm";
import { entitlement } from "./plan";
import { getSettings, patchSettings } from "./settings";

/**
 * Applies the user's current plan: feature settings a lower plan doesn't include are turned off, the LiteLLM key gets
 * the plan's models and its daily allowance as the key budget — or the org plan's models while the user holds a paid org seat (Vixi AI for Work) — and
 * the change is recorded. The instance picks up its default model from
 * `GET /internal/instance/settings` (live, within a minute, or right away when a client calls settings/refresh).
 */
export async function applyEntitlements(ctx: Ctx, userId: string, actor = "system") {
  const ent = await entitlement(ctx.db, userId, ctx.clock.now());
  const plan = ent.plan;
  const [ps] = await ctx.db.select().from(planState).where(eq(planState.userId, userId));
  const now = new Date(ctx.clock.now());
  if (!ps || ps.plan !== plan) {
    const s = await getSettings(ctx.db, userId);
    const off: Record<string, unknown> = {};
    if (!hasFeature(plan, "keepAwake") && s.keepAwakeUntil) off.keepAwakeUntil = null;
    if (!hasFeature(plan, "bestOfTwo") && s.bestOfTwo) off.bestOfTwo = false;
    if (Object.keys(off).length) await patchSettings(ctx.db, userId, off);
    await ctx.db.insert(planState).values({ userId, plan, keyPlan: ps?.keyPlan ?? null, changedAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: planState.userId, set: { plan, changedAt: now, updatedAt: now } });
    await writeAudit(ctx.db, { userId, actor, action: "billing.plan_applied", meta: { from: ps?.plan ?? null, to: plan, complimentary: ent.complimentary, turnedOff: Object.keys(off) } });
  }
  // The key follows the model grant: the personal plan, or the org plan while the user holds a paid org seat. Read, written
  // and recorded under the per-user key lock (litellm.ts), so a key being generated right now can't miss this change.
  await syncModelKey(ctx, userId);
  return plan;
}

/** Retries what applyEntitlements hasn't done yet for someone. Returns how many it applied. */
export async function applyPendingEntitlements(ctx: Ctx, limit = 25): Promise<number> {
  let applied = 0;
  // Plans whose key/state isn't applied yet: accounts without plan_state, or a key update that failed. Keys on an org
  // grant (`org:<plan>`) are kept in step by syncOrgBudget, not compared with the personal plan here.
  const pending = await ctx.db.select({ id: users.id }).from(users).leftJoin(planState, eq(planState.userId, users.id))
    .where(and(
      // Deleted accounts (tombstones) have no plan to apply. AI teammates stay: a failed key update of theirs is retried here.
      notLike(users.email, "%@deleted.invalid"), // lib/auth.ts DELETED_DOMAIN
      or(isNull(planState.userId), isNull(planState.keyPlan), and(ne(planState.keyPlan, planState.plan), notLike(planState.keyPlan, "org:%"))),
    )).limit(limit);
  for (const u of pending) {
    try { await applyEntitlements(ctx, u.id, "system:reconcile"); applied++; } catch (err) { ctx.log.warn({ err: String(err), userId: u.id }, "apply plan failed"); }
  }
  return applied;
}
