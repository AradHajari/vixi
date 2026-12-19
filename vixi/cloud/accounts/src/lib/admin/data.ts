import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { auditEvent, diagnosticReport, instance, subscription } from "@/db/schema/app";
import { user } from "@/db/schema/auth";
import { ENTITLED_STATUSES, type Instance } from "../instances";
import { PLAN_IDS, type PlanId } from "../plans";

/** Read-only queries behind the admin console's pages. */

const LIMIT = 200;

/** The plan each user is entitled to now (highest live subscription; everyone else is Free). */
export async function entitledPlans(db: Db = getDb(), userIds?: string[]): Promise<Map<string, PlanId>> {
  const where = inArray(subscription.status, [...ENTITLED_STATUSES]);
  const rows = await db
    .select({ userId: subscription.userId, plan: subscription.plan })
    .from(subscription)
    .where(userIds ? and(where, inArray(subscription.userId, userIds.length ? userIds : [""])) : where);
  const rank: Record<string, number> = { plus: 1, pro: 2 };
  const out = new Map<string, PlanId>();
  for (const r of rows) {
    const cur = out.get(r.userId);
    if ((rank[r.plan] ?? 0) > (cur ? (rank[cur] ?? 0) : 0)) out.set(r.userId, r.plan as PlanId);
  }
  return out;
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  createdAt: Date;
  plan: PlanId;
  instance: Pick<Instance, "slug" | "status" | "containerName" | "keepAwake"> | null;
}

export async function listUsers(q: string, db: Db = getDb()): Promise<UserRow[]> {
  const term = q.trim();
  const rows = await db
    .select({ u: user, i: instance })
    .from(user)
    .leftJoin(instance, eq(instance.userId, user.id))
    .where(term ? or(ilike(user.email, `%${term}%`), ilike(user.name, `%${term}%`), eq(user.id, term), eq(instance.slug, term)) : undefined)
    .orderBy(desc(user.createdAt))
    .limit(LIMIT);
  const plans = await entitledPlans(db, rows.map((r) => r.u.id));
  return rows.map(({ u, i }) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    emailVerified: u.emailVerified,
    createdAt: u.createdAt,
    plan: plans.get(u.id) ?? "free",
    instance: i ? { slug: i.slug, status: i.status, containerName: i.containerName, keepAwake: i.keepAwake } : null,
  }));
}

export async function planCounts(db: Db = getDb()): Promise<Record<PlanId, number>> {
  const [{ total } = { total: 0 }] = await db.select({ total: sql<number>`count(*)::int` }).from(user);
  const plans = await entitledPlans(db);
  const counts = Object.fromEntries(PLAN_IDS.map((p) => [p, 0])) as Record<PlanId, number>;
  for (const p of plans.values()) counts[p]++;
  counts.free = Math.max(0, total - counts.plus - counts.pro);
  return counts;
}

export interface InstanceRow extends Instance {
  email: string | null;
}

export async function listInstances(db: Db = getDb()): Promise<InstanceRow[]> {
  const rows = await db
    .select({ i: instance, email: user.email })
    .from(instance)
    .leftJoin(user, eq(user.id, instance.userId))
    .orderBy(desc(instance.updatedAt))
    .limit(LIMIT);
  return rows.map((r) => Object.assign(r.i, { email: r.email }));
}

export async function instanceBySlug(slug: string, db: Db = getDb()): Promise<InstanceRow | null> {
  const rows = await db
    .select({ i: instance, email: user.email })
    .from(instance)
    .leftJoin(user, eq(user.id, instance.userId))
    .where(eq(instance.slug, slug))
    .limit(1);
  const r = rows[0];
  return r ? { ...r.i, email: r.email } : null;
}

export async function instanceCounts(db: Db = getDb()): Promise<Record<string, number>> {
  const rows = await db.select({ status: instance.status, n: sql<number>`count(*)::int` }).from(instance).groupBy(instance.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

export type DiagnosticRow = typeof diagnosticReport.$inferSelect & { email: string | null };

export async function listDiagnostics(db: Db = getDb()): Promise<DiagnosticRow[]> {
  const rows = await db
    .select({ d: diagnosticReport, email: user.email })
    .from(diagnosticReport)
    .leftJoin(user, eq(user.id, diagnosticReport.userId))
    .where(eq(diagnosticReport.status, "uploaded"))
    .orderBy(desc(diagnosticReport.createdAt))
    .limit(LIMIT);
  return rows.map((r) => Object.assign(r.d, { email: r.email }));
}

export async function diagnosticById(id: string, db: Db = getDb()): Promise<DiagnosticRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await db
    .select({ d: diagnosticReport, email: user.email })
    .from(diagnosticReport)
    .leftJoin(user, eq(user.id, diagnosticReport.userId))
    .where(eq(diagnosticReport.id, id))
    .limit(1);
  const r = rows[0];
  return r ? { ...r.d, email: r.email } : null;
}

export type AuditRow = typeof auditEvent.$inferSelect & { email: string | null };

export async function listAudit(filter: { user?: string; action?: string }, db: Db = getDb()): Promise<AuditRow[]> {
  const conds = [];
  const who = filter.user?.trim();
  if (who) conds.push(who.includes("@") ? eq(user.email, who.toLowerCase()) : eq(auditEvent.userId, who));
  const action = filter.action?.trim();
  if (action) conds.push(ilike(auditEvent.action, `${action}%`));
  const rows = await db
    .select({ a: auditEvent, email: user.email })
    .from(auditEvent)
    .leftJoin(user, eq(user.id, auditEvent.userId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditEvent.createdAt))
    .limit(LIMIT);
  return rows.map((r) => Object.assign(r.a, { email: r.email }));
}
