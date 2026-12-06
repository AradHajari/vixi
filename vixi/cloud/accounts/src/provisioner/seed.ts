import { randomUUID } from "node:crypto";
import type { Db } from "@/db";
import { oauthClient, oauthClientResource, oauthResource } from "@/db/schema/auth";
import { agentRedirectPattern, parseAgentsOrigin } from "@/lib/agent-url";

export const AGENT_CLIENT_ID = "vixi-agent";
export const DESKTOP_CLIENT_ID = "vixi-desktop";
/** Registered loopback callback; RFC 8252 §7.3: any port is accepted for a native client. */
export const DESKTOP_REDIRECT_URI = "http://127.0.0.1/callback";
export const MOBILE_CLIENT_ID = "vixi-mobile";
export const MOBILE_REDIRECT_URI = "vixi://auth/callback";

const SCOPES = ["openid", "profile", "email", "offline_access"];

type ClientRow = typeof oauthClient.$inferInsert;

async function upsertClient(db: Db, values: ClientRow): Promise<void> {
  await db
    .insert(oauthClient)
    .values(values)
    .onConflictDoUpdate({
      target: oauthClient.clientId,
      set: {
        redirectUris: values.redirectUris,
        scopes: values.scopes,
        skipConsent: values.skipConsent,
        disabled: false,
        tokenEndpointAuthMethod: "none",
        applicationType: values.applicationType,
        grantTypes: values.grantTypes,
        requirePKCE: true,
        updatedAt: values.updatedAt,
      },
    });
}

/**
 * The first-party OIDC clients, upserted on every migrate (web processes cache trusted clients
 * until restart):
 *
 * - `vixi-agent`: every agent container signs in with it. Public, PKCE, no consent screen, and the
 *   wildcard agent callback that `validateRedirectUri` (src/lib/auth.ts) expands to live instances.
 * - `vixi-desktop`: the desktop app, for model access by a local agent. A native public client
 *   (PKCE, loopback redirect on any port) linked to the Vixi API resource, so its access tokens
 *   are JWTs with the `<origin>/api` audience that the Vixi API verifies.
 * - `vixi-mobile`: the iOS and Android app. A native public client (PKCE, `vixi://auth/callback`,
 *   rotating refresh tokens). It signs in without a resource, so its access tokens are opaque; the
 *   Vixi API accepts them for this client only (src/lib/oauth-tokens.ts).
 */
export async function seedClients(db: Db, opts: { agentsOrigin: string; baseUrl: string }): Promise<void> {
  const now = new Date();
  const common = {
    clientSecret: null,
    disabled: false,
    subjectType: "public",
    scopes: SCOPES,
    tokenEndpointAuthMethod: "none",
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    requirePKCE: true,
    createdAt: now,
    updatedAt: now,
  };
  await upsertClient(db, {
    ...common,
    id: randomUUID(),
    clientId: AGENT_CLIENT_ID,
    name: "Vixi",
    skipConsent: true,
    enableEndSession: true,
    redirectUris: [agentRedirectPattern(parseAgentsOrigin(opts.agentsOrigin))],
    applicationType: "web",
  });
  await upsertClient(db, {
    ...common,
    id: randomUUID(),
    clientId: DESKTOP_CLIENT_ID,
    name: "Vixi for desktop",
    // First party, but a native public client: the docs advise against skipping consent there,
    // since any local app can start the flow. The consent page names exactly what is shared.
    skipConsent: false,
    redirectUris: [DESKTOP_REDIRECT_URI],
    applicationType: "native",
  });

  await upsertClient(db, {
    ...common,
    id: randomUUID(),
    clientId: MOBILE_CLIENT_ID,
    name: "Vixi for iPhone and Android",
    // A custom scheme can be claimed by another app; the consent page (shown once, then
    // remembered) is what stands between such an app and a silent sign-in.
    skipConsent: false,
    redirectUris: [MOBILE_REDIRECT_URI],
    applicationType: "native",
  });

  const identifier = `${new URL(opts.baseUrl).origin}/api`;
  await db
    .insert(oauthResource)
    .values({ id: randomUUID(), identifier, name: "Vixi API", createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: oauthResource.identifier });
  await db
    .insert(oauthClientResource)
    .values([
      { id: randomUUID(), clientId: DESKTOP_CLIENT_ID, resourceId: identifier, createdAt: now },
      { id: randomUUID(), clientId: MOBILE_CLIENT_ID, resourceId: identifier, createdAt: now },
    ])
    .onConflictDoNothing();
}
