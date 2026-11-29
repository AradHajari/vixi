import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db";
import { alerts, audit, devices } from "../db/schema";

export interface AuditEntry {
  userId?: string | null; actor: string; action: string; target?: string | null; meta?: Record<string, unknown> | null;
  orgId?: string | null; onBehalfOf?: string | null; evidenceRef?: string | null;
}

export async function writeAudit(db: Db, e: AuditEntry) {
  await db.insert(audit).values({ userId: e.userId ?? null, actor: e.actor, action: e.action, target: e.target ?? null, meta: e.meta ?? null,
    orgId: e.orgId ?? null, onBehalfOf: e.onBehalfOf ?? null, evidenceRef: e.evidenceRef ?? null });
}

/** A device as the person's own audit trail shows it: never its id. */
export interface AuditDevice { name: string; platform: string; os: string | null; current: boolean; signedOut: boolean }
export interface AuditDeviceRef { id: string; name: string; platform: string; os: string | null; revokedAt: Date | null }
interface RawAudit { id: number | string; actor: string; action: string; target: string | null; meta: unknown; at: Date }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Actions whose subject is the signing-in device (the actor) vs. a device named in `target`. */
const ACTOR_SUBJECT = new Set(["auth.login", "user.signup"]);
const TARGET_SUBJECT = new Set(["auth.logout", "device.revoke", "device.rename", "device.push_token"]);
const actorDevice = (actor: string) => /^device:([0-9a-f-]{36})$/i.exec(actor)?.[1] ?? null;
const subjectId = (r: Pick<RawAudit, "actor" | "action" | "target">) =>
  ACTOR_SUBJECT.has(r.action) ? actorDevice(r.actor) : TARGET_SUBJECT.has(r.action) && r.target && UUID.test(r.target) ? r.target : null;

/** Device ids an audit page needs resolved (actors and device targets). */
export function auditDeviceIds(rows: Array<Pick<RawAudit, "actor" | "action" | "target">>): string[] {
  const ids = new Set<string>();
  for (const r of rows) {
    const a = actorDevice(r.actor); if (a) ids.add(a);
    const s = subjectId(r); if (s) ids.add(s);
  }
  return [...ids];
}

/**
 * Pure: adds `device` (the row's subject device) and `by` (the acting device, only when it is a different one) to each
 * row. Names are resolved at read time, so a renamed device shows the name the person sees in Devices. No ids leak.
 */
export function attachDevices(rows: RawAudit[], devs: AuditDeviceRef[], currentDeviceId?: string | null) {
  const byId = new Map(devs.map((d) => [d.id, d]));
  const show = (id: string | null): AuditDevice | null => {
    const d = id ? byId.get(id) : undefined;
    return d ? { name: d.name, platform: d.platform, os: d.os ?? null, current: !!currentDeviceId && d.id === currentDeviceId, signedOut: !!d.revokedAt } : null;
  };
  return rows.map((r) => {
    const subject = subjectId(r);
    const actor = actorDevice(r.actor);
    const by = actor && actor !== subject ? show(actor) : null;
    return {
      id: r.id, actor: r.actor, action: r.action, target: r.target, meta: r.meta, at: r.at.toISOString(),
      device: subject ? show(subject) : null,
      by: by ? { name: by.name, current: by.current } : null,
    };
  });
}

export async function listAudit(db: Db, userId: string, limit = 200, currentDeviceId?: string | null) {
  const rows = await db.select().from(audit).where(eq(audit.userId, userId)).orderBy(desc(audit.at), desc(audit.id)).limit(limit);
  const ids = auditDeviceIds(rows);
  // Scoped to this user: another account's device is never resolved, whatever an audit row points at.
  const devs = ids.length
    ? await db.select({ id: devices.id, name: devices.name, platform: devices.platform, os: devices.os, revokedAt: devices.revokedAt })
      .from(devices).where(and(eq(devices.userId, userId), inArray(devices.id, ids)))
    : [];
  return attachDevices(rows, devs, currentDeviceId);
}

export async function raiseAlert(db: Db, a: { kind: string; severity?: "info" | "warning" | "critical"; message: string; userId?: string | null; meta?: Record<string, unknown> }) {
  await db.insert(alerts).values({ kind: a.kind, severity: a.severity ?? "warning", message: a.message, userId: a.userId ?? null, meta: a.meta ?? null });
}

/** Marks open alerts of these kinds resolved (for one user, or all), once the condition behind them has cleared. */
export async function resolveAlerts(db: Db, kinds: string[], o: { userId?: string; now?: Date } = {}) {
  const rows = await db.update(alerts).set({ resolvedAt: o.now ?? new Date() })
    .where(and(inArray(alerts.kind, kinds), isNull(alerts.resolvedAt), ...(o.userId ? [eq(alerts.userId, o.userId)] : []))).returning({ id: alerts.id });
  return rows.length;
}

/** True when an alert of this kind is still open (so a restart does not add the same standing alert again). */
export async function alertOpen(db: Db, kind: string) {
  const [r] = await db.select({ id: alerts.id }).from(alerts).where(and(eq(alerts.kind, kind), isNull(alerts.resolvedAt))).limit(1);
  return !!r;
}
