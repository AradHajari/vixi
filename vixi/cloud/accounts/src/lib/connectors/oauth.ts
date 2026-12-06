import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { getDb } from "@/db";
import { connectorAccount, connectorAuthRequest } from "@/db/schema/app";
import { seal, sha256Hex, unseal } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { connectorDef } from "./catalog";
import { credentials, oauthApp, readTokens, redirectUri, tokenRequest } from "./providers";
import { sealTokens, type ConnectorAccountRow } from "./vault";

/**
 * The browser leg of a connection. `connections` (or an execute that needs one) mints a link:
 * `<base>/api/connectors/oauth/start?state=…`. Opening it sends the browser to the provider's consent
 * screen with that state and a PKCE challenge; the provider returns to
 * `<base>/api/connectors/oauth/callback`, which exchanges the code, seals the tokens into the account
 * and shows the done page. The state is single-use and lives 15 minutes; only its hash is stored.
 */

export const LINK_TTL_MS = 15 * 60_000;

/** Where the done page sends the browser (the agent's `returnTo`). */
export const RETURN_TARGETS = ["hermes-desktop", "hermes-desktop-dev", "portal"] as const;
export type ReturnTarget = (typeof RETURN_TARGETS)[number];

export interface LinkOptions {
  returnTo?: ReturnTarget | null;
  op?: string | null;
  initiator?: string | null;
}

const baseUrl = () => new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin;
const pkceAad = (connectionId: string) => `connector-pkce:${connectionId}`;

export async function mintLink(account: Pick<ConnectorAccountRow, "id" | "userId">, opts: LinkOptions = {}): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  await getDb()
    .insert(connectorAuthRequest)
    .values({
      stateHash: sha256Hex(state),
      connectionId: account.id,
      userId: account.userId,
      codeVerifierEncrypted: seal(verifier, pkceAad(account.id)),
      returnTo: opts.returnTo ?? null,
      op: opts.op ?? null,
      initiator: opts.initiator ?? null,
      expiresAt: new Date(Date.now() + LINK_TTL_MS),
    });
  return `${baseUrl()}/api/connectors/oauth/start?state=${state}`;
}

export class LinkError extends Error {}

/** The provider consent URL for a start link. */
export async function authorizeUrl(state: string): Promise<string> {
  const db = getDb();
  const rows = await db
    .select({ req: connectorAuthRequest, account: connectorAccount })
    .from(connectorAuthRequest)
    .innerJoin(connectorAccount, eq(connectorAccount.id, connectorAuthRequest.connectionId))
    .where(eq(connectorAuthRequest.stateHash, sha256Hex(state)))
    .limit(1);
  const found = rows[0];
  if (!found || found.req.usedAt) throw new LinkError("This connection link was already used. Ask Vixi for a new one.");
  if (found.req.expiresAt.getTime() < Date.now()) throw new LinkError("This connection link expired. Ask Vixi for a new one.");
  const def = connectorDef(found.account.connector);
  const app = oauthApp(found.account.provider);
  const creds = credentials(found.account.provider);
  if (!def || !app || !creds) throw new LinkError("Vixi does not offer this app right now.");
  const verifier = unseal(found.req.codeVerifierEncrypted, pkceAad(found.account.id));
  const url = new URL(app.authorizeUrl);
  const params: Record<string, string> = {
    client_id: creds.clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    state,
    ...app.authorizeParams,
  };
  const scopes = [...new Set([...app.identityScopes, ...def.scopes])];
  if (scopes.length) params[app.scopeParam] = scopes.join(app.scopeSeparator);
  if (app.pkce) {
    params.code_challenge = createHash("sha256").update(verifier).digest("base64url");
    params.code_challenge_method = "S256";
  }
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

export interface CallbackOutcome {
  connector: string;
  appName: string;
  ok: boolean;
  /** Why it failed, in words for the person in the browser. */
  reason?: string;
  returnTo?: string | null;
  op?: string | null;
}

/** Finish a browser authorization: consume the state, exchange the code, store the tokens. */
export async function completeCallback(params: URLSearchParams): Promise<CallbackOutcome> {
  const state = params.get("state");
  if (!state) throw new LinkError("The app did not say which connection this was. Start again from Vixi.");
  const db = getDb();
  // Consume the state atomically: a replayed callback finds nothing.
  const claimed = await db
    .update(connectorAuthRequest)
    .set({ usedAt: new Date() })
    .where(and(eq(connectorAuthRequest.stateHash, sha256Hex(state)), isNull(connectorAuthRequest.usedAt), gt(connectorAuthRequest.expiresAt, new Date())))
    .returning();
  const req = claimed[0];
  if (!req) throw new LinkError("This connection link expired or was already used. Ask Vixi for a new one.");
  const account = (await db.select().from(connectorAccount).where(eq(connectorAccount.id, req.connectionId)).limit(1))[0];
  if (!account) throw new LinkError("This connection was removed. Ask Vixi for a new one.");
  const def = connectorDef(account.connector);
  const app = oauthApp(account.provider);
  const creds = credentials(account.provider);
  const appName = def?.name ?? account.connector;
  const outcome = { connector: account.connector, appName, returnTo: req.returnTo, op: req.op };
  const fail = async (reason: string, statusReason: string): Promise<CallbackOutcome> => {
    // A repair of a working or expired account keeps its state; only a new connection fails.
    if (account.status === "pending") {
      await db.update(connectorAccount).set({ status: "failed", statusReason }).where(eq(connectorAccount.id, account.id));
    }
    return { ...outcome, ok: false, reason };
  };

  const error = params.get("error");
  if (error) {
    const denied = error === "access_denied";
    return fail(
      denied ? `You did not allow Vixi to use ${appName}.` : `${appName} could not finish the sign-in (${error}).`,
      params.get("error_description")?.slice(0, 300) || (denied ? "The user declined access." : error),
    );
  }
  const code = params.get("code");
  if (!code || !def || !app || !creds) return fail(`${appName} did not complete the sign-in.`, "No authorization code was returned.");

  try {
    const fields: Record<string, string> = { grant_type: "authorization_code", code, redirect_uri: redirectUri() };
    if (app.pkce) fields.code_verifier = unseal(req.codeVerifierEncrypted, pkceAad(account.id));
    const body = await tokenRequest(app, creds, fields);
    const tokens = readTokens(app, body);
    const identity = await app.identify(tokens.accessToken, body);
    const granted = tokens.scope ? tokens.scope.split(/[ ,]+/).filter(Boolean) : [...app.identityScopes, ...def.scopes];
    await db.transaction(async (tx) => {
      // A newer connection of the same provider account retires the older rows (their tokens are
      // dropped, not revoked: revoking at Google would also revoke this new grant) and inherits a name.
      let alias = account.alias;
      if (identity.providerAccountId) {
        const twins = await tx
          .select()
          .from(connectorAccount)
          .where(
            and(
              eq(connectorAccount.userId, account.userId),
              eq(connectorAccount.connector, account.connector),
              eq(connectorAccount.providerAccountId, identity.providerAccountId),
              eq(connectorAccount.disabled, false),
              ne(connectorAccount.id, account.id),
            ),
          );
        for (const twin of twins) {
          alias ??= twin.alias;
          await tx
            .update(connectorAccount)
            .set({ disabled: true, alias: null, status: "inactive", statusReason: "Replaced by a newer connection.", tokensEncrypted: null })
            .where(eq(connectorAccount.id, twin.id));
        }
      }
      await tx
        .update(connectorAccount)
        .set({
          status: "active",
          statusReason: null,
          label: identity.label.slice(0, 200) || appName,
          alias,
          providerAccountId: identity.providerAccountId ?? null,
          scopes: granted,
          tokensEncrypted: sealTokens(account.id, tokens),
          connectedAt: new Date(),
        })
        .where(eq(connectorAccount.id, account.id));
    });
    return { ...outcome, ok: true };
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : err, connector: account.connector }, "connector: code exchange failed");
    return fail(`Vixi could not finish connecting ${appName}. Try again from Vixi.`, "The app's sign-in could not be completed.");
  }
}

/** The done page for an outcome; it alone builds the deep link back to the app. */
export function donePath(o: Pick<CallbackOutcome, "connector" | "ok" | "reason" | "returnTo" | "op">): string {
  const q = new URLSearchParams({ app: o.connector, status: o.ok ? "connected" : "failed" });
  if (o.reason) q.set("reason", o.reason);
  if (o.returnTo && (RETURN_TARGETS as readonly string[]).includes(o.returnTo)) q.set("rt", o.returnTo);
  if (o.op) q.set("op", o.op);
  return `/connections/done?${q.toString()}`;
}

const OP = /^[A-Za-z0-9._:-]{1,128}$/;

/** `vixi://connections/done?op=…&status=…` for the desktop app (its dev build registers vixi-dev://). */
export function appReturnLink(rt: string | undefined, op: string | undefined, ok: boolean): string | undefined {
  const scheme = rt === "hermes-desktop" ? "vixi" : rt === "hermes-desktop-dev" ? "vixi-dev" : undefined;
  if (!scheme || !op || !OP.test(op)) return undefined;
  return `${scheme}://connections/done?${new URLSearchParams({ op, status: ok ? "success" : "failed" }).toString()}`;
}
