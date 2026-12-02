// Applies the plan a person is entitled to (plan.ts) to their settings and model key. In every build, billing or not.
import { hasFeature } from "@hermes/protocol";
import { and, eq, isNotNull, isNull, ne, notLike, or } from "drizzle-orm";
import type { Ctx } from "../context";
import { planState, users } from "../db/schema";
import { writeAudit } from "./audit";
import { syncModelKey } from "./litellm";
import { AI_OFF_GRANT, aiAllowedEmails, entitlement, isGateGrantId } from "./plan";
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
      // Gate grants (plan.ts aiGate: "ai-off", "<plan>+sonnet", "<plan>+haiku") never equal the plan; they are settled.
      or(isNull(planState.userId), isNull(planState.keyPlan), and(ne(planState.keyPlan, planState.plan), notLike(planState.keyPlan, "org:%"),
        ne(planState.keyPlan, AI_OFF_GRANT), notLike(planState.keyPlan, "%+sonnet"), notLike(planState.keyPlan, "%+haiku"))),
    )).limit(limit);
  for (const u of pending) {
    try { await applyEntitlements(ctx, u.id, "system:reconcile"); applied++; } catch (err) { ctx.log.warn({ err: String(err), userId: u.id }, "apply plan failed"); }
  }
  if (!gateSwept) applied += await sweepAiGate(ctx);
  return applied;
}

/**
 * Once per process, after a deploy: brings every recorded model key to the AI gate (plan.ts aiGate) in force now, so
 * closing AI (or reopening it: AI_ALLOWED_EMAILS removed) reaches keys whose plan didn't change. syncModelKey only
 * writes to LiteLLM when the grant differs from plan_state.key_plan. Keys of instances that are asleep are covered too;
 * each instance also re-reads its grant within a minute (routes/internal.ts settings).
 */
let gateSwept = false;
export async function sweepAiGate(ctx: Ctx): Promise<number> {
  gateSwept = true;
  const gated = aiAllowedEmails() !== null;
  const rows = await ctx.db.select({ userId: planState.userId, keyPlan: planState.keyPlan }).from(planState).innerJoin(users, eq(users.id, planState.userId))
    .where(and(notLike(users.email, "%@deleted.invalid"), isNotNull(planState.keyPlan)));
  // Ungated and nobody carries a gate grant: nothing to do (the usual boot).
  const todo = gated ? rows : rows.filter((r) => isGateGrantId(r.keyPlan));
  let n = 0;
  for (const r of todo) {
    try { if ((await syncModelKey(ctx, r.userId)) !== r.keyPlan) n++; } catch (err) { ctx.log.warn({ err: String(err), userId: r.userId }, "ai gate sweep failed"); }
  }
  if (todo.length) ctx.log.info({ gated, checked: todo.length, changed: n }, "ai gate sweep");
  return n;
}
