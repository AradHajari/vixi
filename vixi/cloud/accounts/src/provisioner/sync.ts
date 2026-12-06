import { eq } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "@/db";
import { instance } from "@/db/schema/app";
import { user } from "@/db/schema/auth";
import { randomToken, seal, sha256Hex, unseal } from "@/lib/crypto";
import { planForUser, type Instance } from "@/lib/instances";
import type { ModelKeyAdmin } from "@/lib/litellm";
import { ensureModelKey, revokeModelKey } from "@/lib/model-keys";
import { effectivePlan } from "@/lib/plans";
import type { ContainerRuntime, ManagedContainer } from "./docker";
import { buildContainerSpec, LABEL, type SpecSettings } from "./spec";

/**
 * Converge one user's agent on what the database says. Idempotent and safe to re-run at any
 * point: every step checks before it acts, so a job retried after a crash finishes the work
 * instead of duplicating it.
 */

export interface SyncDeps {
  db: Db;
  runtime: ContainerRuntime;
  keys: ModelKeyAdmin;
  settings: SpecSettings;
  planOverrides: { dailyUsd?: string | undefined; models?: string | undefined };
  log: Logger;
  /** Tell Sablier a session started, so a container we started sleeps after the idle time. */
  registerSession?: (containerName: string) => Promise<void>;
  /** Remove the instance's backups (restic). */
  forgetBackups?: (slug: string) => Promise<void>;
}

export type SyncResult =
  | { action: "none"; reason: string }
  | { action: "deleted" }
  | { action: "converged"; created: boolean; recreated: boolean; started: boolean; keyRotated: boolean };

export async function syncUser(userId: string, deps: SyncDeps): Promise<SyncResult> {
  const { db, log } = deps;
  const rows = await db.select().from(instance).where(eq(instance.userId, userId)).limit(1);
  const row = rows[0];
  if (!row) return { action: "none", reason: "no instance" };
  const owner = await db.select({ id: user.id }).from(user).where(eq(user.id, userId)).limit(1);
  if (row.status === "deleting" || !owner[0]) {
    await teardown(row, deps);
    return { action: "deleted" };
  }
  try {
    return await converge(row, deps);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(instance)
      .set({ status: row.status === "provisioning" ? "error" : row.status, lastError: message.slice(0, 1000) })
      .where(eq(instance.id, row.id));
    log.error({ err, userId, slug: row.slug }, "sync: converge failed");
    throw err;
  }
}

async function converge(row: Instance, deps: SyncDeps): Promise<SyncResult> {
  const { db, runtime, keys, log } = deps;
  const planId = await planForUser(row.userId, db);
  const plan = effectivePlan(planId, deps.planOverrides);
  const keepAwake = row.keepAwake && plan.keepAwake;
  const updates: Partial<typeof instance.$inferInsert> = {};

  // 1. Model key: one per user (shared with a desktop agent), budget and models from the plan.
  const { key: modelKey, minted: keyRotated } = await ensureModelKey(db, keys, row.userId, plan);

  // 2. Instance token, stable across container recreation.
  let instanceToken = row.instanceTokenEncrypted ? unseal(row.instanceTokenEncrypted, row.id) : null;
  if (!instanceToken) {
    instanceToken = randomToken("vxi_");
    updates.instanceTokenEncrypted = seal(instanceToken, row.id);
    updates.instanceTokenHash = sha256Hex(instanceToken);
  }
  // Persist secrets before they reach a container, so a crash never strands an unknown key.
  if (Object.keys(updates).length) await db.update(instance).set(updates).where(eq(instance.id, row.id));

  // 3. Volume and container.
  const volumeLabels = { [LABEL.managed]: "true", [LABEL.instanceId]: row.id, [LABEL.slug]: row.slug };
  await runtime.ensureVolume(row.volumeName, volumeLabels);
  const spec = buildContainerSpec(
    {
      instanceId: row.id,
      userId: row.userId,
      slug: row.slug,
      containerName: row.containerName,
      volumeName: row.volumeName,
      plan,
      keepAwake,
      modelKey,
      instanceToken,
    },
    deps.settings,
  );
  let current = await runtime.inspect(row.containerName);
  let recreated = false;
  const imageChanged = await imageMoved(runtime, current, spec.image);
  if (current && (current.labels[LABEL.configHash] !== spec.configHash || imageChanged)) {
    log.info({ slug: row.slug, imageChanged }, "sync: container config or image changed; recreating (volume kept)");
    await runtime.remove(row.containerName);
    current = null;
    recreated = true;
  }
  let created = false;
  let started = false;
  if (!current) {
    await runtime.create(spec);
    await runtime.start(row.containerName);
    created = !recreated;
    started = true;
  } else if (current.state === "stopped" && (keepAwake || row.status === "provisioning" || row.status === "error")) {
    await runtime.start(row.containerName);
    started = true;
  }
  if (started && !keepAwake && deps.registerSession) {
    await deps.registerSession(row.containerName).catch((err: unknown) =>
      log.warn({ err, slug: row.slug }, "sync: could not register a Sablier session"),
    );
  }
  const after = await runtime.inspect(row.containerName);
  await db
    .update(instance)
    .set({
      status: after?.state === "running" ? "running" : "sleeping",
      plan: plan.id,
      image: spec.image,
      lastError: null,
    })
    .where(eq(instance.id, row.id));
  log.info({ slug: row.slug, plan: plan.id, created, recreated, started, keepAwake }, "sync: converged");
  return { action: "converged", created, recreated, started, keyRotated };
}

/**
 * Whether the container runs an older image than its tag now names: `docker compose pull` of a
 * :latest agent image changes no setting, so the config hash alone would keep the old container.
 */
async function imageMoved(runtime: ContainerRuntime, current: ManagedContainer | null, ref: string): Promise<boolean> {
  if (!current?.imageId || !runtime.imageId) return false;
  const want = await runtime.imageId(ref);
  return want !== null && want !== current.imageId;
}

async function teardown(row: Instance, deps: SyncDeps): Promise<void> {
  const { db, runtime, keys, log } = deps;
  await db.update(instance).set({ status: "deleting" }).where(eq(instance.id, row.id));
  await runtime.remove(row.containerName);
  await runtime.removeVolume(row.volumeName);
  await revokeModelKey(db, keys, row.userId);
  if (deps.forgetBackups) await deps.forgetBackups(row.slug);
  await db.delete(instance).where(eq(instance.id, row.id));
  log.info({ slug: row.slug, userId: row.userId }, "sync: instance deleted (container, volume, model key, backups)");
}
