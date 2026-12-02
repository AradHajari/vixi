// Account deletion (DELETE /v1/me; App Store 5.1.1(v)). Order matters: everything that can fail against an outside system
// (Stripe, the instance, the model key, blob objects) runs first and is idempotent, so a failed attempt can simply be
// retried while the caller still has a valid session. Only then are the devices revoked and the rows removed.
//
// Retention (docs/API.md "Account deletion"):
//  - deleted: sessions/devices/tokens, instance row, vault (incl. model key), connections, settings, memberships, knowledge,
//    education data, blobs (rows and objects), push tokens, payment methods, passkeys, node pairings: every
//    table whose FK to users is ON DELETE CASCADE, except the three below. Personal work memories (`memories`, agent
//    scope: no cascading FK) are deleted by hand; team and org memories stay with their organization.
//  - kept, no personal data: the `users` row becomes a tombstone (id only; email `deleted-<id>@deleted.invalid`, name
//    "Deleted account", no password), which frees the email for a new signup; `subscriptions`, `mandates`, `ledger` and
//    `payment_customers` (processor ids, plan and amounts; the processor's customer is blanked of email and name) for tax/accounting and chargeback evidence; `trials` (a card
//    fingerprint hash so a deleted account cannot take a second free trial); `audit` rows (user id and actor ids only).
//  - the instance is stopped first; once its container has exited the data volume is removed from its worker
//    (DockerDriver.removeVolume, a one-shot purge job). If it has not exited in time or the removal fails, an
//    `account_deletion.purge_volume` alert makes the janitor (sweepPurgeVolumes) do it later. Its restic backups in R2/S3
//    (users/<instance id>/) are deleted too, and again by the janitor when the instance could still push one.
import { randomUUID } from "node:crypto";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import type { Ctx } from "../context";
import { blobs, connections, instances, invites, magicCodes, memberships, orgs, paymentCustomers, paymentMethods, subscriptions, users, agents, workflows, devices, alerts } from "../db/schema";
import { DriverNotFound } from "../drivers/types";
import { isDeletedAccountEmail, type UserRow, revokeDevice } from "../lib/auth";
import { CHANNEL_PREFIX } from "../lib/events";
import { conflict, forbidden, invalid, upstream } from "../lib/errors";
import { findDef, revokeCredential } from "./connections";
import { LITELLM_SERVICE } from "./litellm";
import { writeAudit, raiseAlert } from "./audit";
import { DELETED_DOMAIN } from "../lib/auth";
import { assertOwnerMayLeave, lockSetup } from "./self-hosted";
import { upsertSubscription } from "@closed";
import { deleteExports } from "./account-export";
import { purgeUserBackups } from "./backup-purge";
import { adminDeleteOrg } from "./org-admin";

/** Tables kept (anonymously) for legal/accounting reasons, even though their FK to users is ON DELETE CASCADE. */
const RETAINED = new Set(["subscriptions", "mandates", "ledger", "payment_customers"]);
const DONE = new Set(["canceled", "incomplete_expired"]);
export { DELETED_DOMAIN };

export interface DeletionSummary { devices: number; subscriptionsCanceled: number; instance: boolean; volumeRemoved: boolean; backupsRemoved: number; blobs: number }

/**
 * Refuses (409) while the account still holds something other people depend on. An organization the user owns alone
 * with nobody else in it goes away with the account (returned so the caller deletes it); one with other people in it
 * needs a second owner first.
 */
async function assertNothingShared(ctx: Ctx, userId: string): Promise<string[]> {
  await assertOwnerMayLeave(ctx, userId);
  const owned = await ctx.db.select({ orgId: memberships.orgId, name: orgs.name }).from(memberships).innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.userId, userId), eq(memberships.role, "owner"), eq(memberships.status, "active"), isNull(orgs.deletedAt)));
  const goesWithAccount: string[] = [];
  for (const o of owned) {
    const [other] = await ctx.db.select({ id: memberships.userId }).from(memberships)
      .where(and(eq(memberships.orgId, o.orgId), eq(memberships.role, "owner"), eq(memberships.status, "active"), sql`${memberships.userId} <> ${userId}`)).limit(1);
    if (other) continue;
    const [person] = await ctx.db.select({ id: memberships.userId }).from(memberships).innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.orgId, o.orgId), eq(memberships.status, "active"), eq(users.kind, "person"), sql`${memberships.userId} <> ${userId}`)).limit(1);
    if (person) throw conflict(`You are the only owner of "${o.name}" and other people are in it. Make someone else an owner first.`);
    goesWithAccount.push(o.orgId);
  }
  const [a] = await ctx.db.select({ id: agents.userId }).from(agents).where(and(eq(agents.ownerId, userId), goesWithAccount.length ? notInArray(agents.orgId, goesWithAccount) : undefined)).limit(1);
  const [w] = await ctx.db.select({ id: workflows.id }).from(workflows).where(and(eq(workflows.ownerId, userId), goesWithAccount.length ? notInArray(workflows.orgId, goesWithAccount) : undefined)).limit(1);
  if (a || w) throw conflict("You still own AI teammates or workflows in an organization. Hand them over or delete them first.");
  return goesWithAccount;
}

async function cancelSubscriptions(ctx: Ctx, userId: string, actor: string): Promise<number> {
  const subs = (await ctx.db.select().from(subscriptions).where(eq(subscriptions.userId, userId))).filter((s) => !DONE.has(s.status));
  if (!subs.length) return 0;
  // Fail closed: never delete the account while a subscription could still bill it.
  if (!ctx.billing) throw upstream("Billing is unavailable right now, so the subscription can't be cancelled. Try again shortly.");
  let n = 0;
  for (const s of subs) {
    try {
      const info = await ctx.billing.cancelNow(s.processorSubscriptionId);
      await upsertSubscription(ctx, userId, info, actor);
      n++;
    } catch (err) {
      // Already gone at the processor is fine (idempotent retry); anything else aborts before any data is touched.
      const status = await ctx.billing.retrieveSubscription(s.processorSubscriptionId).then((i) => i.status, () => null);
      if (status && DONE.has(status)) { ctx.log.info({ userId, err: String(err) }, "subscription already ended"); continue; }
      // The fake processor (PAYMENTS_PROCESSOR=fake: local stack, tests) keeps subscriptions in memory only, so after a
      // control restart (tsx watch, scripts/dev restart) it no longer knows them. Such a subscription can never charge
      // anyone: end the row here. Real processors still fail closed.
      if (s.processor !== "fake" || status !== null) throw upstream("Couldn't cancel the subscription. Nothing was deleted; try again.");
      const now = new Date(ctx.clock.now());
      await ctx.db.update(subscriptions).set({ status: "canceled", endedAt: s.endedAt ?? now, endReason: "canceled", cancelAtPeriodEnd: false, nextPaymentAttempt: null, nextAttemptOurs: false, pastDueSince: null, updatedAt: now })
        .where(eq(subscriptions.id, s.id));
      ctx.log.warn({ userId, sub: s.processorSubscriptionId, err: String(err) }, "fake-processor subscription unknown to the processor (restarted); ended locally");
      n++;
    }
  }
  if (ctx.processor) {
    for (const m of await ctx.db.select().from(paymentMethods).where(and(eq(paymentMethods.userId, userId), isNull(paymentMethods.removedAt)))) {
      await ctx.processor.detachMethod(m.processorMethodId).catch((err) => ctx.log.warn({ userId, err: String(err) }, "detach payment method failed"));
    }
  }
  return n;
}

async function deleteModelKey(ctx: Ctx, userId: string) {
  const base = ctx.env.MODEL_PROXY_URL?.replace(/\/$/, "");
  if (!base) return;
  const item = await ctx.vault.findSystem(userId, LITELLM_SERVICE).catch(() => null);
  const key = item?.values.key;
  if (!key) return;
  const res = await ctx.fetch(`${base}/key/delete`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ctx.env.LITELLM_MASTER_KEY ?? ""}` }, body: JSON.stringify({ keys: [key] }),
  }).catch(() => null);
  if (!res || (!res.ok && res.status !== 404)) throw upstream("Couldn't remove the model key. Nothing was deleted; try again.");
}

/** FK columns that reference users(id) with ON DELETE CASCADE, read from the catalog so new tables are covered. */
async function cascadeTargets(ctx: Ctx): Promise<Array<{ table: string; column: string }>> {
  const rows = await ctx.db.execute(sql`
    select c.conrelid::regclass::text as tbl, a.attname as col
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'users'::regclass and c.confdeltype = 'c' and array_length(c.conkey, 1) = 1`);
  const list = (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows) as Array<{ tbl: string; col: string }>;
  return list.map((r) => ({ table: r.tbl.replace(/^public\./, "").replace(/"/g, ""), column: r.col })).filter((t) => !RETAINED.has(t.table));
}

type Tx = Parameters<Parameters<Ctx["db"]["transaction"]>[0]>[0];

/**
 * Copies of the person's email/name that live in other people's rows (company knowledge, meeting notes, class rosters) and
 * so are not removed by the user-id cascade: the owner address on documents and in their source ACL, organizer/attendee
 * addresses on meeting bots, and LMS roster entries.
 */
export async function scrubDenormalizedPii(tx: Tx, userId: string, email: string) {
  const e = email.toLowerCase();
  await tx.execute(sql`update documents set owner_email = null where lower(owner_email) = ${e}`);
  await tx.execute(sql`update documents set source_acl = jsonb_set(source_acl, '{users}', coalesce((select jsonb_agg(u) from jsonb_array_elements_text(source_acl->'users') u where lower(u) <> ${e}), '[]'::jsonb))
    where source_acl is not null and jsonb_typeof(source_acl->'users') = 'array' and exists (select 1 from jsonb_array_elements_text(source_acl->'users') u where lower(u) = ${e})`);
  await tx.execute(sql`update meeting_bots set organizer_email = null where lower(organizer_email) = ${e}`);
  await tx.execute(sql`update meeting_bots set attendees = array(select a from unnest(attendees) a where lower(a) <> ${e}) where exists (select 1 from unnest(attendees) a where lower(a) = ${e})`);
  await tx.execute(sql`update lms_roster set email = null, name = 'Deleted account', user_id = null where user_id = ${userId} or lower(email) = ${e}`);
}

/**
 * Ends the account's OAuth credentials at the providers (rows and vault go with the cascade, devices later). Best effort:
 * a provider failure never blocks deletion. Rows are handled one after another, each excluded once done, so the last
 * Google-family row sees no holder in this account and the shared grant is revoked exactly once (when nobody else holds it).
 */
async function revokeProviderGrants(ctx: Ctx, userId: string) {
  const done: string[] = [];
  for (const c of await ctx.db.select().from(connections).where(eq(connections.userId, userId))) {
    if (findDef(c.connectionId)?.auth === "oauth" && c.vaultItemId) {
      done.push(c.id);
      await revokeCredential(ctx, { userId, connectionId: c.connectionId, vaultItemId: c.vaultItemId, account: c.account, excludeRowIds: done }).catch(() => null);
    }
  }
}

/**
 * How long after a service is removed its container may still hold the volume (and push a last backup): the 75 s stop
 * grace (drivers/docker.ts STOP_GRACE_NS) plus margin. The janitor leaves a volume alone until then.
 */
export const PURGE_QUIESCE_MS = 120_000;

/** What a purge alert's `meta` carries: the volume, the instance whose backups go with it, and the earliest safe time. */
export const purgeMeta = (ctx: Pick<Ctx, "clock">, o: { volume: string; node?: string | null; instanceId?: string | null; stopped?: boolean }) =>
  ({ volume: o.volume, ...(o.node ? { node: o.node } : {}), ...(o.instanceId ? { instanceId: o.instanceId } : {}), ...(o.stopped ? {} : { notBefore: ctx.clock.now() + PURGE_QUIESCE_MS }) });

/** Deletes the instance's restic backups (users/<instance id>/); 0 when backups are not configured. Throws on any S3 error. */
async function purgeBackups(ctx: Ctx, instanceId: string): Promise<number> {
  const e = ctx.env;
  if (!e.BACKUP_S3_ENDPOINT || !e.BACKUP_ACCESS_KEY_ID || !e.BACKUP_SECRET_ACCESS_KEY) return 0;
  return purgeUserBackups({ endpoint: e.BACKUP_S3_ENDPOINT, bucket: e.BACKUP_S3_BUCKET, accessKeyId: e.BACKUP_ACCESS_KEY_ID, secretAccessKey: e.BACKUP_SECRET_ACCESS_KEY }, instanceId, ctx.fetch);
}

/**
 * Janitor for volumes of deleted accounts that could not be removed in the request (the instance was still stopping, the
 * purge job failed, a wake re-created the service mid-delete, or the volume sweep found one left behind). Retries every
 * open `account_deletion.purge_volume` alert and resolves it once the volume is gone. A volume is only touched when no
 * instance row uses it, its service no longer exists and the stop grace has passed; the instance's backups are then
 * purged again (its last snapshot is pushed while it stops). Idempotent.
 */
let purgeSweepRunning = false;
export async function sweepPurgeVolumes(ctx: Ctx): Promise<number> {
  if (!ctx.driver.removeVolume || purgeSweepRunning) return 0; // single-flight: overlapping sweeps fought over the same purge-<volume>-<n> job names
  purgeSweepRunning = true;
  try {
    return await sweepPurgeVolumesOnce(ctx);
  } finally { purgeSweepRunning = false; }
}

async function sweepPurgeVolumesOnce(ctx: Ctx): Promise<number> {
  if (!ctx.driver.removeVolume) return 0;
  // Open alerts only, in SQL: every resolved one ever raised stays in the table (read every 2 min before, item 95).
  const open = await ctx.db.select().from(alerts).where(and(eq(alerts.kind, "account_deletion.purge_volume"), isNull(alerts.resolvedAt)));
  let done = 0;
  for (const a of open) {
    const { volume, instanceId, notBefore } = (a.meta ?? {}) as { volume?: string; instanceId?: string; notBefore?: number };
    if (!volume) continue;
    try {
      if (typeof notBefore === "number" && ctx.clock.now() < notBefore) continue;
      const [row] = await ctx.db.select({ id: instances.id }).from(instances).where(eq(instances.volumeName, volume)).limit(1);
      if (row) { ctx.log.error({ volume, alert: a.id }, "purge volume skipped: an instance row still uses it"); continue; }
      // The service is named after the same id as its volume; while it exists its container may have the volume mounted (the orphan sweep removes it).
      const service = volume.replace(/^hermes-user-/, "hermes-u-");
      if ((await ctx.driver.status(service)).state !== "missing") { ctx.log.warn({ volume, service }, "purge volume waiting: its service still exists"); continue; }
      await ctx.driver.removeVolume(volume, { attempts: 12, pollMs: 8000 });
      if (instanceId) await purgeBackups(ctx, instanceId);
      await ctx.db.update(alerts).set({ resolvedAt: new Date() }).where(eq(alerts.id, a.id));
      done++;
    } catch (err) { ctx.log.warn({ volume, err: String(err) }, "purge volume retry failed"); }
  }
  return done;
}

/**
 * Scales the instance to 0 and waits (up to DRAIN_TIMEOUT_MS) for its task to exit. Only then is the service removed and
 * `true` returned: swarm forgets a removed service's task at once, while the container keeps its volume mounted and
 * pushes a last backup for up to the stop grace, so "removed" alone never means "stopped". On a timeout the service is
 * left scaled to 0 (deleteAccount removes it at the end, and a retry can still watch it stop).
 */
async function stopInstance(ctx: Ctx, serviceName: string, waitMs = ctx.env.DRAIN_TIMEOUT_MS): Promise<boolean> {
  try { await ctx.driver.stop(serviceName); } catch (err) { if (!(err instanceof DriverNotFound)) throw err; }
  const deadline = Date.now() + waitMs;
  for (;;) {
    const st = await ctx.driver.status(serviceName);
    if (st.state === "stopped" || st.state === "missing") { await ctx.driver.destroy(serviceName); return true; }
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, ctx.env.DRAIN_POLL_MS));
  }
}

/**
 * `background: true` (the in-app DELETE /v1/me, items 10/43/114): the request does not wait for the container to exit or
 * for the volume removal job (18-55 s, past the mobile client's timeout). The instance is scaled to 0 and its backups,
 * files and rows go inline as before; the volume (and a second backup purge) is left to the purge janitor, which waits
 * out the stop grace (PURGE_QUIESCE_MS) first and is kicked right away.
 */
export async function deleteAccount(ctx: Ctx, user: UserRow, actor: string, o: { background?: boolean } = {}): Promise<DeletionSummary> {
  // Single flight per account: two DELETE /v1/me (a double tap, a retry while the first still runs) both ran the whole
  // teardown and audited twice. The second caller gets 409; one after the first finished finds the tombstone.
  const lockKey = `${CHANNEL_PREFIX}:account-delete:${user.id}`;
  const lockVal = randomUUID();
  const got = await ctx.redis.set(lockKey, lockVal, "PX", DELETE_LOCK_MS, "NX").catch(() => "OK");
  if (got !== "OK") throw conflict("Your account is already being deleted.");
  try {
    const [now] = await ctx.db.select({ email: users.email }).from(users).where(eq(users.id, user.id));
    if (!now || isDeletedAccountEmail(now.email)) return { devices: 0, subscriptionsCanceled: 0, instance: false, volumeRemoved: false, backupsRemoved: 0, blobs: 0 };
    return await deleteAccountLocked(ctx, user, actor, o);
  } finally {
    if ((await ctx.redis.get(lockKey).catch(() => null)) === lockVal) await ctx.redis.del(lockKey).catch(() => 0);
  }
}

/** Longest one deletion holds its per-account lock (a crash mid-way frees it for a retry after this). */
const DELETE_LOCK_MS = 15 * 60_000;

/** The only accounts an operator may delete (DELETE /v1/admin/test-accounts/:account): QA/eval throwaways at example.com. */
export const TEST_ACCOUNT_DOMAIN = "example.com";
export const isTestAccountEmail = (email: string) => email.trim().toLowerCase().endsWith(`@${TEST_ACCOUNT_DOMAIN}`);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TestAccountDeletion { deleted: boolean; alreadyGone: boolean; userId: string | null; email: string | null; summary?: DeletionSummary }

/**
 * Operator cleanup of a throwaway QA/eval account (a crashed e2e run that never reached its own DELETE /v1/me): by user id
 * or email, exactly the same teardown as the person deleting it themselves (deleteAccount: subscription, processor customer,
 * model key, instance + volume + backups, files, rows). Refuses every address outside @example.com, admins, the caller and
 * AI teammates. Idempotent: an unknown id/email or an already deleted account answers alreadyGone.
 */
export async function deleteTestAccount(ctx: Ctx, account: string, by: { userId: string; actor: string }): Promise<TestAccountDeletion> {
  const key = account.trim();
  const byId = UUID_RE.test(key);
  const only = `Only test accounts (@${TEST_ACCOUNT_DOMAIN}) can be deleted here.`;
  if (!byId && !key.includes("@")) throw invalid("Give a user id or an email address.");
  if (!byId && !isTestAccountEmail(key)) throw forbidden(only);
  const [u] = await ctx.db.select().from(users).where(byId ? eq(users.id, key.toLowerCase()) : eq(users.email, key.toLowerCase())).limit(1);
  if (!u || isDeletedAccountEmail(u.email)) return { deleted: false, alreadyGone: true, userId: u?.id ?? (byId ? key.toLowerCase() : null), email: byId ? null : key.toLowerCase() };
  if (!isTestAccountEmail(u.email)) throw forbidden(only);
  if (u.kind !== "person") throw forbidden("AI teammates are removed from their organization, not here.");
  if (u.role === "admin" || u.id === by.userId) throw forbidden("Admin accounts can't be deleted here.");
  const summary = await deleteAccount(ctx, u, by.actor, { background: ctx.env.ACCOUNT_DELETE_BACKGROUND });
  return { deleted: true, alreadyGone: false, userId: u.id, email: u.email, summary };
}

async function deleteAccountLocked(ctx: Ctx, user: UserRow, actor: string, o: { background?: boolean }): Promise<DeletionSummary> {
  const userId = user.id;
  const soloOrgs = await assertNothingShared(ctx, userId);
  const canceled = await cancelSubscriptions(ctx, userId, actor);
  // The processor's customer keeps only its id: no real email or name at a third party once the account is gone.
  const [customer] = await ctx.db.select().from(paymentCustomers).where(eq(paymentCustomers.userId, userId));
  if (customer && ctx.processor?.name === customer.processor) {
    try { await ctx.processor.anonymizeCustomer(customer.customerId); } catch (err) {
      ctx.log.warn({ userId, err: String(err) }, "anonymize payment customer failed");
      throw upstream("Couldn't remove your details from the payment processor. Nothing was deleted; try again.");
    }
  }
  await deleteModelKey(ctx, userId);
  await revokeProviderGrants(ctx, userId);

  // Instance: stop it, and once its container has exited remove the service and then the volume (if the driver can).
  // A volume that could not be removed here, or whose container was not seen to exit, is left to the janitor.
  const inst = await ctx.orchestrator.get(userId);
  let volumeRemoved = false;
  let stopped = false;
  if (inst) {
    try { stopped = await stopInstance(ctx, inst.serviceName, o.background ? 0 : undefined); } catch (err) { throw upstream(`Couldn't stop your instance (${String(err).slice(0, 80)}). Nothing was deleted; try again.`); }
    if (stopped && ctx.driver.removeVolume && !o.background) {
      try { await ctx.driver.removeVolume(inst.volumeName); volumeRemoved = true; } catch (err) { ctx.log.warn({ userId, err: String(err) }, "remove volume failed"); }
    }
    if (!volumeRemoved) {
      await raiseAlert(ctx.db, { kind: "account_deletion.purge_volume", severity: "warning", userId, message: "Account deleted: remove this user's instance data volume.", meta: purgeMeta(ctx, { volume: inst.volumeName, node: inst.node, instanceId: inst.id, stopped }) });
    }
  }

  // The instance's memory (and everything else on its volume) also lives in the per-user restic backups in R2/S3: gone
  // with the account. After the instance has stopped (it pushes a last backup on the way down), before the rows; when it
  // was not seen to stop, the janitor purges them once more with the volume. Idempotent.
  let backupsRemoved = 0;
  if (inst) {
    try { backupsRemoved = await purgeBackups(ctx, inst.id); } catch (err) { throw upstream(`Couldn't remove your backups (${String(err).slice(0, 80)}). Nothing was deleted; try again.`); }
  }

  // Uploaded files: objects first (rows go with the cascade).
  const files = await ctx.db.select({ key: blobs.key }).from(blobs).where(eq(blobs.ownerId, userId));
  for (const f of files) await ctx.blobs.driver.delete(f.key).catch((err) => { throw upstream(`Couldn't remove uploaded files (${String(err).slice(0, 80)}). Nothing was deleted; try again.`); });
  // "Download your data" zips (exports/<user>/…) are not blob rows.
  await deleteExports(ctx, userId);

  // Organizations that only this person was in: soft-delete them (members detached, teammates retired) with the account.
  for (const orgId of soloOrgs) {
    const [o] = await ctx.db.select({ slug: orgs.slug }).from(orgs).where(eq(orgs.id, orgId));
    if (o) await adminDeleteOrg(ctx, orgId, o.slug, { userId, actor });
  }

  // Sessions are revoked only after the rows are gone (below): a failure in the transaction must leave the person able to retry.
  // Listed again inside the transaction (a sign-in racing the deletion added one) and after it (one added since).
  const devs = new Set((await ctx.db.select({ id: devices.id }).from(devices).where(eq(devices.userId, userId))).map((d) => d.id));

  const targets = await cascadeTargets(ctx);
  await ctx.db.transaction(async (tx) => {
    // Again under the lock sign-ups take: one that landed since the first check keeps the owner.
    if (ctx.env.SELF_HOSTED) { await lockSetup(tx); await assertOwnerMayLeave(ctx, userId, tx); }
    for (const d of await tx.select({ id: devices.id }).from(devices).where(eq(devices.userId, userId))) devs.add(d.id);
    // Tables can reference each other without cascade, so retry failed deletes after the others have gone.
    let pending = targets;
    for (let round = 0; pending.length && round < 6; round++) {
      const failed: typeof pending = [];
      for (const t of pending) {
        try { await tx.transaction((sp) => sp.execute(sql`delete from ${sql.identifier(t.table)} where ${sql.identifier(t.column)} = ${userId}`)); } catch { failed.push(t); }
      }
      pending = failed;
    }
    if (pending.length) throw upstream(`Couldn't remove all account data (${pending.map((t) => t.table).join(", ")}).`);
    // Personal work memories have no FK that cascades (scope_id is a plain id, created_by only detaches): same rule as
    // the offboarding handoff (services/knowledge/memories.ts handoffMemories), in every organization. Team and org
    // memories stay with their organization.
    await tx.execute(sql`delete from memories where scope = 'agent'
      and (scope_id = ${userId} or acl_users = array[${userId}::uuid] or (created_by = ${userId} and cardinality(acl_users) <= 1))`);
    await tx.execute(sql`update memories set acl_users = array_remove(acl_users, ${userId}::uuid) where ${userId}::uuid = any(acl_users)`);
    await scrubDenormalizedPii(tx, userId, user.email);
    await tx.delete(magicCodes).where(eq(magicCodes.email, user.email));
    await tx.delete(invites).where(eq(invites.email, user.email));
    await tx.update(users).set({ email: `deleted-${userId}@${DELETED_DOMAIN}`, name: "Deleted account", passwordHash: null, role: "user", orgId: null }).where(eq(users.id, userId));
  });

  // A wake that was mid-flight while the service was removed above may have created it again before the rows went; the rows
  // are gone now, so remove it for good (the orchestrator rechecks after its own driver call, the orphan sweep catches the rest).
  // Such a service had the volume mounted again (re-creating it if it was just removed) and can push a backup after the
  // purge above, so both go to the janitor. A service that was not seen to stop is still there too: its alert is already open.
  if (inst) {
    const back = stopped && await ctx.driver.status(inst.serviceName).then((st) => st.state !== "missing", () => true);
    await ctx.driver.destroy(inst.serviceName).catch((err) => ctx.log.warn({ userId, err: String(err) }, "second service removal failed (orphan sweep will retry)"));
    if (back) {
      volumeRemoved = false;
      await raiseAlert(ctx.db, { kind: "account_deletion.purge_volume", severity: "warning", userId, message: "Account deleted while its instance was starting: remove this user's instance data volume.", meta: purgeMeta(ctx, { volume: inst.volumeName, node: inst.node, instanceId: inst.id }) });
    }
  }

  // Closes the person's open sockets at the edge (and kills any token still in flight); the rows are already gone. A device
  // a sign-in or refresh created after the rows went (it raced the tombstone check) is revoked here too.
  for (const d of await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, userId), isNull(devices.revokedAt)))) devs.add(d.id);
  for (const id of devs) await revokeDevice(ctx, id, "account_deleted");
  await ctx.events.tunnelRecheck(userId);

  const summary: DeletionSummary = { devices: devs.size, subscriptionsCanceled: canceled, instance: !!inst, volumeRemoved, backupsRemoved, blobs: files.length };
  await writeAudit(ctx.db, { userId, actor, action: "account.delete", target: userId, meta: { ...summary, ...(o.background ? { volumeDeferred: !volumeRemoved } : {}) } });
  if (o.background && inst && !volumeRemoved) void sweepPurgeVolumes(ctx).catch((err) => ctx.log.warn({ userId, err: String(err) }, "purge sweep kick failed"));
  return summary;
}
