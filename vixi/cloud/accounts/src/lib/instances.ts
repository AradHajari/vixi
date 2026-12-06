import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { instance, subscription } from "@/db/schema/app";
import { randomSlug, sha256Hex } from "./crypto";
import { ENTITLED_STATUSES } from "./entitlement";
import { hasTeamPlan } from "./orgs";
import { isPlanId, type PlanId } from "./plans";

export type Instance = typeof instance.$inferSelect;

export { ENTITLED_STATUSES };

export async function slugExists(slug: string, db: Db = getDb()): Promise<boolean> {
  const rows = await db
    .select({ id: instance.id })
    .from(instance)
    .where(and(eq(instance.slug, slug), ne(instance.status, "deleting")))
    .limit(1);
  return rows.length > 0;
}

export async function getInstanceForUser(userId: string, db: Db = getDb()): Promise<Instance | undefined> {
  const rows = await db.select().from(instance).where(eq(instance.userId, userId)).limit(1);
  return rows[0];
}

export async function getInstanceByToken(token: string, db: Db = getDb()): Promise<Instance | undefined> {
  if (!token.startsWith("vxi_")) return undefined;
  const rows = await db
    .select()
    .from(instance)
    .where(and(eq(instance.instanceTokenHash, sha256Hex(token)), ne(instance.status, "deleting")))
    .limit(1);
  return rows[0];
}

/**
 * The plan a user is entitled to right now, from Stripe-sourced subscription rows: their
 * organization's Team subscription first, then their own.
 */
export async function planForUser(userId: string, db: Db = getDb()): Promise<PlanId> {
  if (await hasTeamPlan(userId, db)) return "team";
  const rows = await db
    .select({ plan: subscription.plan })
    .from(subscription)
    .where(and(eq(subscription.userId, userId), inArray(subscription.status, [...ENTITLED_STATUSES])))
    .orderBy(desc(subscription.updatedAt));
  // Highest entitled plan wins if (briefly) more than one subscription is live.
  const plans = new Set(rows.map((r) => r.plan).filter(isPlanId));
  if (plans.has("pro")) return "pro";
  if (plans.has("plus")) return "plus";
  return "free";
}

/**
 * Create the user's instance row if it does not exist. Returns the row and whether it was created.
 * The provisioner does the rest; the row starts as `provisioning`.
 */
export async function ensureInstanceRow(
  userId: string,
  plan: PlanId,
  db: Db = getDb(),
): Promise<{ row: Instance; created: boolean }> {
  const existing = await getInstanceForUser(userId, db);
  if (existing) return { row: existing, created: false };
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = randomSlug();
    const inserted = await db
      .insert(instance)
      .values({
        userId,
        slug,
        plan,
        status: "provisioning",
        containerName: `vixi-agent-${slug}`,
        volumeName: `vixi-agent-${slug}-data`,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return { row: inserted[0], created: true };
    // Either the user got a row concurrently (return it) or the slug collided (try another).
    const raced = await getInstanceForUser(userId, db);
    if (raced) return { row: raced, created: false };
  }
  throw new Error("Could not allocate an instance slug");
}
