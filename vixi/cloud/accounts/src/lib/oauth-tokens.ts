import { createHash } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { oauthAccessToken, oauthClient, session } from "@/db/schema/auth";

/**
 * Opaque OAuth access tokens, as the OAuth provider stores them. The provider is configured with
 * this hash (`storeTokens` in src/lib/auth.ts), so the Vixi API can look a token up without a
 * client secret. It is the provider's default hashing (SHA-256, base64url, no padding), made
 * explicit so that the two never drift apart.
 */
export function hashOAuthToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

/**
 * Clients whose opaque access tokens the Vixi API accepts: the apps. Without a `resource` on the
 * authorize and token requests their access tokens are opaque; with `resource=<origin>/api` they
 * are JWTs for that audience (verified in src/lib/api.ts). Either works. `vixi-agent` tokens
 * belong to an agent's own sign-in and never unlock the Vixi API.
 */
export const OPAQUE_TOKEN_CLIENTS: ReadonlySet<string> = new Set(["vixi-mobile", "vixi-desktop"]);

/**
 * The user id an opaque access token was issued to, or null when the token is unknown, expired,
 * revoked, from a disabled client or a client outside the allowlist, or tied to a session that has
 * ended. Mirrors the provider's own introspection rules.
 */
export async function verifyOpaqueAccessToken(token: string, db: Db = getDb()): Promise<string | null> {
  if (token.length < 16 || token.length > 512) return null;
  const now = new Date();
  const rows = await db
    .select({
      userId: oauthAccessToken.userId,
      clientId: oauthAccessToken.clientId,
      sessionId: oauthAccessToken.sessionId,
      disabled: oauthClient.disabled,
    })
    .from(oauthAccessToken)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthAccessToken.clientId))
    .where(
      and(eq(oauthAccessToken.token, hashOAuthToken(token)), isNull(oauthAccessToken.revoked), gt(oauthAccessToken.expiresAt, now)),
    )
    .limit(1);
  const row = rows[0];
  if (!row?.userId || row.disabled || !OPAQUE_TOKEN_CLIENTS.has(row.clientId)) return null;
  if (row.sessionId) {
    const live = await db
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.id, row.sessionId), gt(session.expiresAt, now)))
      .limit(1);
    if (live.length === 0) return null;
  }
  return row.userId;
}
