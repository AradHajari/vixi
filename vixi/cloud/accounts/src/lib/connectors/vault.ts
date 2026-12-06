import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { connectorAccount } from "@/db/schema/app";
import { seal, unseal } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { credentials, oauthApp, readTokens, TokenEndpointError, tokenRequest, type TokenSet } from "./providers";

/**
 * The per-account token vault. Tokens are sealed with AES-256-GCM under VIXI_ENCRYPTION_KEY, with the
 * account id as additional data, and only ever unsealed here, to call the provider. A refresh runs
 * under a row lock so two calls never spend the same (possibly single-use) refresh token.
 */

export type ConnectorAccountRow = typeof connectorAccount.$inferSelect;

const AAD = (accountId: string) => `connector:${accountId}`;
/** Refresh this long before the provider's expiry. */
const SKEW_MS = 60_000;

export function sealTokens(accountId: string, tokens: TokenSet): string {
  return seal(JSON.stringify(tokens), AAD(accountId));
}

export function openTokens(row: Pick<ConnectorAccountRow, "id" | "tokensEncrypted">): TokenSet | undefined {
  if (!row.tokensEncrypted) return undefined;
  return JSON.parse(unseal(row.tokensEncrypted, AAD(row.id))) as TokenSet;
}

/** The grant can no longer be used: the user must connect again. */
export class GrantExpired extends Error {}

const due = (t: TokenSet) => t.expiresAt !== undefined && t.expiresAt - SKEW_MS <= Date.now();

/**
 * A usable access token for the account. With `force`, refresh even if the stored token looks
 * valid (the provider just rejected it). Throws GrantExpired when the account must be reconnected,
 * after marking it `expired`.
 */
export async function accessToken(accountId: string, { force = false } = {}): Promise<string> {
  const db = getDb();
  const first = (await db.select().from(connectorAccount).where(eq(connectorAccount.id, accountId)).limit(1))[0];
  const tokens = first && openTokens(first);
  if (!first || !tokens || first.status !== "active") throw new GrantExpired("The account is not connected.");
  if (!force && !due(tokens)) return tokens.accessToken;
  if (!tokens.refreshToken) {
    await markExpired(accountId, "The provider's access expired and it gave no refresh token.");
    throw new GrantExpired("The connection expired.");
  }
  // The refresh happens under the row lock so two calls never spend one rotating refresh token.
  const refreshed = await db.transaction(async (tx): Promise<string | undefined> => {
    const row = (await tx.select().from(connectorAccount).where(eq(connectorAccount.id, accountId)).for("update").limit(1))[0];
    const current = row && openTokens(row);
    if (!row || !current || row.status !== "active") throw new GrantExpired("The account is not connected.");
    // A peer refreshed while this call waited for the lock: use its token.
    if (current.accessToken !== tokens.accessToken && !due(current)) return current.accessToken;
    const app = oauthApp(row.provider);
    const creds = credentials(row.provider);
    if (!app || !creds || !current.refreshToken) throw new GrantExpired("The provider is not configured.");
    let next: TokenSet;
    try {
      next = readTokens(app, await tokenRequest(app, creds, { grant_type: "refresh_token", refresh_token: current.refreshToken }));
    } catch (err) {
      // Revoked or lapsed for good: marked after the transaction, which a throw here would roll back.
      if (err instanceof TokenEndpointError && err.grantRevoked) return undefined;
      throw err;
    }
    // Providers that do not rotate refresh tokens omit them from the answer: keep the old one.
    const merged: TokenSet = { ...next, refreshToken: next.refreshToken ?? current.refreshToken };
    await tx.update(connectorAccount).set({ tokensEncrypted: sealTokens(accountId, merged) }).where(eq(connectorAccount.id, accountId));
    return merged.accessToken;
  });
  if (refreshed === undefined) {
    await markExpired(accountId, "The app's access was revoked or expired; reconnect it.");
    throw new GrantExpired("The connection expired.");
  }
  return refreshed;
}

export async function markExpired(accountId: string, reason: string): Promise<void> {
  await getDb().update(connectorAccount).set({ status: "expired", statusReason: reason }).where(eq(connectorAccount.id, accountId));
}

/** Revoke the grant at the provider, best effort: the stored tokens are deleted either way. */
export async function revokeAtProvider(row: ConnectorAccountRow): Promise<void> {
  const app = oauthApp(row.provider);
  const creds = credentials(row.provider);
  let tokens: TokenSet | undefined;
  try {
    tokens = openTokens(row);
  } catch {
    return;
  }
  if (!app?.revoke || !creds || !tokens) return;
  try {
    await app.revoke(tokens, creds);
  } catch (err) {
    logger.warn({ err, connector: row.connector, account: row.id }, "connector: provider revocation failed");
  }
}
