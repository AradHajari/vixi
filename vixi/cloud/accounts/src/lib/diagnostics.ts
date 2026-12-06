import { createHash } from "node:crypto";
import { and, count, eq, gt, isNotNull, lt, or } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { auditEvent, diagnosticReport } from "@/db/schema/app";
import { ApiError } from "./api-error";
import { readCapped } from "./body";
import { randomToken, safeEqual } from "./crypto";
import { logger } from "./logger";
import { diagnosticsStore, type ObjectStore } from "./object-store";

/**
 * "Send diagnostics" and `vixi debug share --vixi`: upstream's upload client
 * (hermes_cli/diagnostics_upload.py) against Vixi instead of Nous.
 *
 *   POST /api/diagnostics/upload-url {contentType, sizeBytes}  (authenticated) → {id, uploadUrl, viewUrl, expiresAt}
 *   PUT  <uploadUrl> (the gzipped bundle, exactly sizeBytes)                 → 200
 *
 * The caller is a cloud agent (its instance token) or a person signed in to their Vixi account
 * (session, or the desktop/CLI OAuth access token). The upload URL is on this service and carries a
 * one-time token; the bundle is written to the private diagnostics bucket. Only Vixi staff read it,
 * in the admin console (`viewUrl`). Redaction happens on the client before upload (upstream's
 * force-mode redaction). Bundles are deleted after RETENTION_DAYS.
 */

export const RETENTION_DAYS = 30;
export const MAX_BUNDLE_BYTES = 32 * 1024 * 1024;
export const UPLOAD_WINDOW_MS = 60 * 60_000;
export const DAILY_LIMIT = 20;
export const CONTENT_TYPE = "application/gzip";

export interface Caller {
  userId: string;
  source: "agent" | "app";
  instanceId: string | null;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

function baseUrl(): string {
  return new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
}

export function viewUrl(id: string): string {
  return `${baseUrl()}/admin/diagnostics/${id}`;
}

function storeOrUnavailable(store: ObjectStore | null): ObjectStore {
  if (!store) throw new ApiError(503, "diagnostics_unavailable", "Diagnostics uploads are not available on this server.");
  return store;
}

export interface UploadTicket {
  id: string;
  uploadUrl: string;
  viewUrl: string;
  expiresAt: string;
  retentionDays: number;
}

export async function createUpload(
  caller: Caller,
  body: { contentType: string; sizeBytes: number },
  opts: { db?: Db; store?: ObjectStore | null; now?: Date } = {},
): Promise<UploadTicket> {
  storeOrUnavailable(opts.store === undefined ? diagnosticsStore() : opts.store);
  if (body.contentType !== CONTENT_TYPE) {
    throw new ApiError(400, "invalid_request", `contentType must be ${CONTENT_TYPE}.`);
  }
  if (!Number.isInteger(body.sizeBytes) || body.sizeBytes < 1 || body.sizeBytes > MAX_BUNDLE_BYTES) {
    throw new ApiError(413, "too_large", `A diagnostics bundle must be between 1 byte and ${MAX_BUNDLE_BYTES} bytes.`);
  }
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const [today] = await db
    .select({ n: count() })
    .from(diagnosticReport)
    .where(and(eq(diagnosticReport.userId, caller.userId), gt(diagnosticReport.createdAt, new Date(now.getTime() - 86_400_000))));
  if ((today?.n ?? 0) >= DAILY_LIMIT) {
    throw new ApiError(429, "rate_limited", "Too many diagnostics uploads today. Try again tomorrow.", { "Retry-After": "3600" });
  }
  const token = randomToken("vdu_");
  const expiresAt = new Date(now.getTime() + RETENTION_DAYS * 86_400_000);
  const [row] = await db
    .insert(diagnosticReport)
    .values({
      userId: caller.userId,
      source: caller.source,
      instanceId: caller.instanceId,
      objectKey: "",
      contentType: body.contentType,
      sizeBytes: body.sizeBytes,
      uploadTokenHash: hashToken(token),
      createdAt: now,
      expiresAt,
    })
    .returning({ id: diagnosticReport.id });
  if (!row) throw new Error("diagnostic_report insert returned nothing");
  const objectKey = `diagnostics/${now.toISOString().slice(0, 10)}/${row.id}.json.gz`;
  await db.update(diagnosticReport).set({ objectKey }).where(eq(diagnosticReport.id, row.id));
  const url = new URL(`/api/diagnostics/uploads/${row.id}`, baseUrl());
  url.searchParams.set("token", token);
  return { id: row.id, uploadUrl: url.toString(), viewUrl: viewUrl(row.id), expiresAt: expiresAt.toISOString(), retentionDays: RETENTION_DAYS };
}

/** The PUT to an upload URL: one time, within the hour, exactly the announced size and type, gzip. */
export async function receiveUpload(
  id: string,
  token: string | null,
  req: Request,
  opts: { db?: Db; store?: ObjectStore | null; now?: Date } = {},
): Promise<void> {
  const store = storeOrUnavailable(opts.store === undefined ? diagnosticsStore() : opts.store);
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const rows = await db.select().from(diagnosticReport).where(eq(diagnosticReport.id, id)).limit(1);
  const row = rows[0];
  const valid =
    row &&
    token &&
    row.status === "pending" &&
    row.uploadTokenHash &&
    safeEqual(hashToken(token), row.uploadTokenHash) &&
    now.getTime() - row.createdAt.getTime() < UPLOAD_WINDOW_MS;
  if (!valid) throw new ApiError(403, "invalid_upload_url", "This upload link is invalid, used or expired.");
  const type = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== row.contentType) throw new ApiError(400, "invalid_request", `Content-Type must be ${row.contentType}.`);
  const bytes = await readCapped(req, row.sizeBytes, "The upload is larger than announced.");
  if (bytes.byteLength !== row.sizeBytes) throw new ApiError(400, "size_mismatch", "The upload size does not match the announced size.");
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new ApiError(400, "invalid_request", "The bundle must be gzip.");
  // Claim first, so two concurrent PUTs cannot both store.
  const claimed = await db
    .update(diagnosticReport)
    .set({ uploadTokenHash: null })
    .where(and(eq(diagnosticReport.id, id), eq(diagnosticReport.status, "pending"), isNotNull(diagnosticReport.uploadTokenHash)))
    .returning({ id: diagnosticReport.id });
  if (claimed.length === 0) throw new ApiError(403, "invalid_upload_url", "This upload link is invalid, used or expired.");
  try {
    await store.put(row.objectKey, bytes, row.contentType);
  } catch (err) {
    logger.error({ err, id }, "diagnostics: object store write failed");
    await db.update(diagnosticReport).set({ uploadTokenHash: row.uploadTokenHash }).where(eq(diagnosticReport.id, id));
    throw new ApiError(502, "storage_unavailable", "Diagnostics storage is unavailable. Try again shortly.");
  }
  await db.update(diagnosticReport).set({ status: "uploaded", uploadedAt: now }).where(eq(diagnosticReport.id, id));
  await db.insert(auditEvent).values({
    userId: row.userId,
    action: "diagnostics.uploaded",
    data: { reportId: id, source: row.source, sizeBytes: row.sizeBytes },
  });
  logger.info({ id, userId: row.userId, source: row.source, size: row.sizeBytes }, "diagnostics: bundle stored");
}

/**
 * Retention: delete bundles past their expiry, and uploads never completed within the hour. The
 * object goes first, so a failed delete is retried on the next sweep instead of leaking the object.
 */
export async function sweepDiagnostics(
  opts: { db?: Db; store?: ObjectStore | null; now?: Date } = {},
): Promise<number> {
  const db = opts.db ?? getDb();
  const store = opts.store === undefined ? diagnosticsStore() : opts.store;
  const now = opts.now ?? new Date();
  const due = await db
    .select({ id: diagnosticReport.id, objectKey: diagnosticReport.objectKey, status: diagnosticReport.status })
    .from(diagnosticReport)
    .where(
      or(
        lt(diagnosticReport.expiresAt, now),
        and(eq(diagnosticReport.status, "pending"), lt(diagnosticReport.createdAt, new Date(now.getTime() - UPLOAD_WINDOW_MS))),
      ),
    )
    .limit(1000);
  let removed = 0;
  for (const r of due) {
    if (r.status === "uploaded") {
      if (!store) continue;
      try {
        await store.delete(r.objectKey);
      } catch (err) {
        logger.error({ err, id: r.id }, "diagnostics: object delete failed; retrying next sweep");
        continue;
      }
    }
    await db.delete(diagnosticReport).where(eq(diagnosticReport.id, r.id));
    removed += 1;
  }
  return removed;
}

/** Account deletion: remove the person's bundles now (rows cascade with the user; objects do not). */
export async function deleteUserDiagnostics(userId: string, opts: { db?: Db; store?: ObjectStore | null } = {}): Promise<void> {
  const db = opts.db ?? getDb();
  const store = opts.store === undefined ? diagnosticsStore() : opts.store;
  const rows = await db
    .select({ id: diagnosticReport.id, objectKey: diagnosticReport.objectKey })
    .from(diagnosticReport)
    .where(and(eq(diagnosticReport.userId, userId), eq(diagnosticReport.status, "uploaded")));
  if (rows.length === 0 || !store) return;
  for (const r of rows) await store.delete(r.objectKey);
  await db.delete(diagnosticReport).where(eq(diagnosticReport.userId, userId));
}
