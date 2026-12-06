import { and, eq, inArray } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "@/db";
import { instance } from "@/db/schema/app";
import type { ContainerRuntime } from "./docker";
import { LABEL } from "./spec";

/**
 * Whole-fleet reconciliation, run at startup and on a schedule:
 * - every instance gets a sync job (cheap when nothing changed: a few inspects and no writes),
 *   which also repairs plan changes whose webhook-triggered job was lost;
 * - status columns are refreshed from Docker;
 * - managed containers without an instance row (left by a crash mid-delete) are removed.
 *   Their volumes are kept and logged: deleting data is only ever done by an explicit teardown.
 */
export interface ReconcileDeps {
  db: Db;
  runtime: ContainerRuntime;
  log: Logger;
  enqueue: (userId: string, reason: string) => Promise<void>;
}

export interface ReconcileReport {
  instances: number;
  orphansRemoved: string[];
  statusUpdated: number;
}

export async function reconcileAll(deps: ReconcileDeps): Promise<ReconcileReport> {
  const { db, runtime, log } = deps;
  const rows = await db.select().from(instance);
  const containers = await runtime.listManaged();
  const byName = new Map(containers.map((c) => [c.name, c]));
  const known = new Set(rows.map((r) => r.containerName));

  let statusUpdated = 0;
  for (const row of rows) {
    const c = byName.get(row.containerName);
    if (row.status === "running" || row.status === "sleeping") {
      const actual = c ? (c.state === "running" ? "running" : "sleeping") : null;
      if (actual && actual !== row.status) {
        await db.update(instance).set({ status: actual }).where(eq(instance.id, row.id));
        statusUpdated++;
      }
    }
    await deps.enqueue(row.userId, "reconcile");
  }

  const orphansRemoved: string[] = [];
  for (const c of containers) {
    if (known.has(c.name)) continue;
    log.warn({ container: c.name, slug: c.labels[LABEL.slug] }, "reconcile: removing container with no instance (volume kept)");
    await runtime.remove(c.name);
    orphansRemoved.push(c.name);
  }
  log.info({ instances: rows.length, orphans: orphansRemoved.length, statusUpdated }, "reconcile: done");
  return { instances: rows.length, orphansRemoved, statusUpdated };
}

/** Apply a Docker lifecycle event to the instance's status column. */
export async function applyContainerEvent(db: Db, name: string, action: string): Promise<void> {
  const status = action === "start" ? "running" : action === "die" || action === "stop" ? "sleeping" : null;
  if (!status) return;
  // Provisioning, error and deleting are owned by the sync job; events only flip running/sleeping.
  await db
    .update(instance)
    .set({ status })
    .where(and(eq(instance.containerName, name), inArray(instance.status, ["running", "sleeping"])));
}
