import { gunzipSync } from "node:zlib";
import { lt, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { telemetryDaily, telemetryPackage } from "@/db/schema/app";
import { ApiError } from "./api-error";

/**
 * Opt-in usage stats: the ingest side of upstream's shared-metrics contract
 * (hermes_cli/observability/shared_metrics_sender.py). Agents send one package a day only after the
 * person chose "Share" (telemetry.shared_metrics.send); this endpoint is anonymous like upstream's.
 *
 *   202 stored · 400 malformed (never retried) · 413 over 1 MiB · 429 retry later · 5xx retry
 *
 * What is kept: per UTC day, metric and dimension set, the summed value and how many packages
 * contributed. The install id, the package's resource block (beyond OS family, architecture, install
 * method and version, counted the same way), the address and the account are not stored. Package
 * ids are remembered 30 days so a resend is not counted twice.
 */

export const MAX_PACKAGE_BYTES = 1024 * 1024;
export const PACKAGE_ID_RETENTION_DAYS = 30;
const RESOURCE_METRIC = "vixi.package.resource";
const RESOURCE_KEYS = ["architecture", "hermes_version", "install_method", "os_family"] as const;

const dimValue = z.union([z.string().max(256), z.number().finite(), z.boolean()]);
const Metric = z.object({
  name: z.string().regex(/^hermes\.[a-z0-9_.]{1,120}$/),
  type: z.string().max(32),
  dimensions: z.record(z.string().regex(/^[a-z0-9_]{1,64}$/), dimValue).refine((d) => Object.keys(d).length <= 32),
  value: z.number().int().min(0).max(1e12),
});
const Package = z.object({
  schema_version: z.string().regex(/^hermes\.shared_metrics\.v[1-9][0-9]?$/),
  package_id: z.uuid(),
  install_id: z.uuid(),
  period_start: z.iso.datetime({ offset: true }),
  period_end: z.iso.datetime({ offset: true }),
  generated_at: z.iso.datetime({ offset: true }),
  resource: z.record(z.string().max(64), dimValue),
  metrics: z.array(Metric).min(1).max(10_000),
});
export type TelemetryPackage = z.infer<typeof Package>;

/** The request body as a package: gzip (Content-Encoding) undone, 1 MiB caps on both sides. */
export function parsePackage(raw: Uint8Array, contentEncoding: string | null): TelemetryPackage {
  if (raw.byteLength > MAX_PACKAGE_BYTES) throw new ApiError(413, "too_large", "Packages are capped at 1 MiB.");
  let bytes: Buffer = Buffer.from(raw);
  const enc = (contentEncoding ?? "").trim().toLowerCase();
  if (enc === "gzip") {
    try {
      bytes = gunzipSync(bytes, { maxOutputLength: MAX_PACKAGE_BYTES });
    } catch (err) {
      if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new ApiError(413, "too_large", "Packages are capped at 1 MiB.");
      throw new ApiError(400, "malformed", "The body is not valid gzip.");
    }
  } else if (enc && enc !== "identity") {
    throw new ApiError(400, "malformed", "Unsupported Content-Encoding.");
  }
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ApiError(400, "malformed", "The body is not JSON.");
  }
  const parsed = Package.safeParse(json);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ApiError(400, "malformed", first ? `${first.path.join(".")}: ${first.message}` : "Invalid package.");
  }
  return parsed.data;
}

function canonical(dims: Record<string, string>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(dims).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

interface Row {
  metric: string;
  dimensions: Record<string, string>;
  key: string;
  total: number;
}

/** The package's metrics, summed per metric and dimension set, plus one resource row. */
export function aggregate(pkg: TelemetryPackage): Row[] {
  const rows = new Map<string, Row>();
  const add = (metric: string, raw: Record<string, string | number | boolean>, value: number) => {
    const dimensions = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, String(v)]));
    const key = canonical(dimensions);
    const id = `${metric}\u0000${key}`;
    const row = rows.get(id);
    if (row) row.total += value;
    else rows.set(id, { metric, dimensions, key, total: value });
  };
  for (const m of pkg.metrics) add(m.name, m.dimensions, m.value);
  const resource: Record<string, string> = {};
  for (const k of RESOURCE_KEYS) {
    const v = pkg.resource[k];
    if (v !== undefined) resource[k] = String(v);
  }
  add(RESOURCE_METRIC, resource, 1);
  return [...rows.values()];
}

/** Store a package once: a package id seen before is acknowledged and not counted again. */
export async function ingest(pkg: TelemetryPackage, db: Db = getDb()): Promise<"stored" | "duplicate"> {
  const day = new Date(pkg.period_end).toISOString().slice(0, 10);
  const rows = aggregate(pkg);
  return db.transaction(async (tx) => {
    const fresh = await tx
      .insert(telemetryPackage)
      .values({ packageId: pkg.package_id })
      .onConflictDoNothing()
      .returning({ id: telemetryPackage.packageId });
    if (fresh.length === 0) return "duplicate";
    for (let i = 0; i < rows.length; i += 500) {
      await tx
        .insert(telemetryDaily)
        .values(rows.slice(i, i + 500).map((r) => ({ day, metric: r.metric, dimensionsKey: r.key, dimensions: r.dimensions, total: r.total, packages: 1 })))
        .onConflictDoUpdate({
          target: [telemetryDaily.day, telemetryDaily.metric, telemetryDaily.dimensionsKey],
          set: {
            total: sql`${telemetryDaily.total} + excluded.total`,
            packages: sql`${telemetryDaily.packages} + 1`,
          },
        });
    }
    return "stored";
  });
}

export async function sweepTelemetryPackages(db: Db = getDb(), now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - PACKAGE_ID_RETENTION_DAYS * 86_400_000);
  const rows = await db.delete(telemetryPackage).where(lt(telemetryPackage.receivedAt, cutoff)).returning({ id: telemetryPackage.packageId });
  return rows.length;
}
