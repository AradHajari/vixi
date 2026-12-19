import { createHash } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { user } from "@/db/schema/auth";
import { webSessionCode } from "@/db/schema/app";

/** One-time web-session codes (see src/lib/web-session.ts). No API imports: auth.ts uses this. */

export const WEB_SESSION_TTL_MS = 60_000;
/** Served by the Better Auth plugin in src/lib/web-session-plugin.ts, which can set the cookie. */
export const WEB_SESSION_PATH = "/api/auth/vixi/web-session";

export function hashCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("base64url");
}

/**
 * Consume a code: at most one caller ever gets `{ userId, next }` for it, and only within its
 * lifetime and while the account still exists and is verified. Everything else returns null.
 */
export async function consumeWebSession(code: string, db: Db = getDb()): Promise<{ userId: string; next: string } | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
  const now = new Date();
  const rows = await db
    .update(webSessionCode)
    .set({ usedAt: now })
    .where(and(eq(webSessionCode.codeHash, hashCode(code)), isNull(webSessionCode.usedAt), gt(webSessionCode.expiresAt, now)))
    .returning({ userId: webSessionCode.userId, next: webSessionCode.next });
  const row = rows[0];
  if (!row) return null;
  const owner = await db.select({ verified: user.emailVerified }).from(user).where(eq(user.id, row.userId)).limit(1);
  if (!owner[0]?.verified) return null;
  return row;
}
