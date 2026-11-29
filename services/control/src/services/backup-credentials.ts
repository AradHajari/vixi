// Per-instance backup credentials (security audit 2026-11-11, Gateways #1). The bucket-wide R2 key never enters a user
// container: the instance asks control right before each restic run (GET /internal/instance/backup-credentials) and
// gets short-lived R2 temporary credentials that only reach `users/<instanceId>/` of the backup bucket. restic's
// environment is readable from the model's terminal while it runs (same unix user, gVisor cannot exec an execute-only
// binary), so what it holds must be worth nothing beyond this one account's own repository.
import { createHmac } from "node:crypto";
import type { Ctx } from "../context";
import type { Env } from "../env";
import { upstream } from "../lib/errors";

/** Long enough for the nightly run (agent timeout 3600 s) plus the stop-time run; short enough to be useless later. */
export const BACKUP_CRED_TTL_S = 2 * 3600;

/** The Cloudflare account that owns the R2 bucket: BACKUP_R2_ACCOUNT_ID, else the `<account>.r2.cloudflarestorage.com` endpoint. */
export function r2AccountId(e: Env): string | null {
  if (e.BACKUP_R2_ACCOUNT_ID) return e.BACKUP_R2_ACCOUNT_ID;
  try {
    return /^([0-9a-f]{32})\.r2\.cloudflarestorage\.com$/i.exec(new URL(e.BACKUP_S3_ENDPOINT ?? "").host)?.[1] ?? null;
  } catch { return null; }
}

/** Instances get backups only when control can mint scoped credentials; a bucket-wide key is never handed out. */
export function backupsConfigured(e: Env): boolean {
  return !!(e.BACKUP_S3_ENDPOINT && e.BACKUP_ACCESS_KEY_ID && e.BACKUP_SECRET_ACCESS_KEY && e.BACKUP_PASSWORD_SECRET
    && e.BACKUP_R2_API_TOKEN && r2AccountId(e));
}

export const backupPrefix = (instanceId: string) => `users/${instanceId}/`;

export function resticRepository(e: Env, instanceId: string): string {
  return `s3:${e.BACKUP_S3_ENDPOINT!.replace(/\/$/, "")}/${e.BACKUP_S3_BUCKET}/users/${instanceId}`;
}

/** Derived, so nothing extra to store: restore re-derives it from the same secret (docs/runbooks/restore.md). */
export function resticPassword(e: Env, instanceId: string): string {
  return createHmac("sha256", e.BACKUP_PASSWORD_SECRET!).update(`restic:${instanceId}`).digest("hex");
}

export interface BackupCredentials {
  repository: string; password: string; accessKeyId: string; secretAccessKey: string; sessionToken: string; expiresAt: string;
}

/** R2 temporary credentials (object read/write) limited to this instance's prefix, parented by BACKUP_ACCESS_KEY_ID. */
export async function mintBackupCredentials(ctx: Pick<Ctx, "env" | "fetch" | "clock">, instanceId: string): Promise<BackupCredentials> {
  const e = ctx.env;
  if (!backupsConfigured(e)) throw upstream("backups are not configured");
  if (!/^[0-9a-f-]{8,64}$/i.test(instanceId)) throw upstream("bad instance id");
  const res = await ctx.fetch(`https://api.cloudflare.com/client/v4/accounts/${r2AccountId(e)}/r2/temp-access-credentials`, {
    method: "POST",
    headers: { authorization: `Bearer ${e.BACKUP_R2_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ bucket: e.BACKUP_S3_BUCKET, parentAccessKeyId: e.BACKUP_ACCESS_KEY_ID, permission: "object-read-write",
      ttlSeconds: BACKUP_CRED_TTL_S, prefixes: [backupPrefix(instanceId)] }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => null) as { success?: boolean; result?: { accessKeyId?: string; secretAccessKey?: string; sessionToken?: string } } | null;
  const r = body?.result;
  if (!res.ok || !body?.success || !r?.accessKeyId || !r.secretAccessKey || !r.sessionToken) {
    throw upstream(`backup credentials unavailable (${res.status})`);
  }
  return {
    repository: resticRepository(e, instanceId), password: resticPassword(e, instanceId),
    accessKeyId: r.accessKeyId, secretAccessKey: r.secretAccessKey, sessionToken: r.sessionToken,
    expiresAt: new Date(ctx.clock.now() + BACKUP_CRED_TTL_S * 1000).toISOString(),
  };
}
