// Connections registry (W3.6) built from packages/protocol/connections.json.
import { randomUUID } from "node:crypto";
import { accessState, CONNECTIONS, type Connection, type ConnectionDef, type ConnectionState, isChromiumOs, isLimited, normScope, requestScopes, shopifyMissingScopes } from "@hermes/protocol";
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, notInArray, or } from "drizzle-orm";
import type { Ctx } from "../context";
import { connectionFlows, connections, devices, shopifyStores } from "../db/schema";
import type { Env } from "../env";
import { CHANNEL_PREFIX } from "../lib/events";

export interface OAuthProvider {
  /** Env var prefix for `<PREFIX>_CLIENT_ID` / `<PREFIX>_CLIENT_SECRET` (YouTube reuses Google's client). */
  envPrefix: string;
  authUrl: string;
  tokenUrl: string;
  /** Refresh goes to a different endpoint than the code exchange, with no grant_type (Figma). */
  refreshUrl?: string;
  /** Connection id whose callback URL this provider shares, so only that one URL is registered with the provider
   *  (YouTube uses Google's: a second Google redirect URI is "redirect_uri_mismatch" until it is added in the console). */
  scopeParam?: string;
  scopeSep: string;
  /** Formats the catalog scopes to request (`requestScopes`) for the provider: prefixes, implicit extras. */
  scopes: (def: ConnectionDef, list: string[]) => string[];
  /**
   * The provider merges a new consent into the earlier grant, so an upgrade asks only for the new scope (Google:
   * include_granted_scopes=true; Dropbox: include_granted_scopes=user, sent on upgrades only).
   */
  incremental?: "google" | "dropbox";
  extra?: Record<string, string>;
  /** How the token endpoint wants the client credentials: in the form body (default) or as HTTP Basic auth. */
  clientAuth?: "body" | "basic";
  /** Token request encoding: form (default) or JSON (Notion). */
  tokenBody?: "form" | "json";
  /** Account label from the token response itself (dotted paths, first non-empty string wins). */
  tokenAccount?: string[];
  /** Account label when the token response has none: call url with the new token, read dotted `fields` in order. */
  profile?: { url: string; fields: string[]; method?: "GET" | "POST"; body?: string; headers?: Record<string, string>; scheme?: string };
  /** Redirect query parameters to keep with the token (QuickBooks sends the company id as realmId). */
  callbackParams?: string[];
  /** Lifetime to assume when the token response has no expires_in, so it still gets refreshed (Salesforce). */
  assumeExpiresIn?: number;
  /**
   * Callback path id when it differs from the connection id: a second connection on the same OAuth app reuses that
   * app's registered redirect URI (`/v1/oauth/callback/<callback>`); the flow's `state` tells them apart.
   */
  callback?: string;
  /** How Disconnect ends this provider's credential; none = no revoke API (or not wired): the token is only forgotten here. */
  revoke?: OAuthRevoke;
}

/**
 * `token`: only this token ends (unique per authorization). `shared`: what is revoked may also be held by another
 * connection: Google's /revoke ends the whole user+client grant (every Vixi account, Google/YouTube/Classroom, staging
 * and prod share the client); Slack user tokens are the same string for every install by that user.
 */
export interface OAuthRevoke {
  scope: "token" | "shared";
  request: (t: { access?: string; refresh?: string }, creds: { clientId: string; clientSecret: string }) => [string, RequestInit] | null;
}

const form = (body: Record<string, string>): RequestInit => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
const bearer = (token: string): RequestInit => ({ method: "POST", headers: { authorization: `Bearer ${token}` } });
const GOOGLE_REVOKE: OAuthRevoke = {
  scope: "shared",
  request: (t) => (t.refresh ?? t.access ? ["https://oauth2.googleapis.com/revoke", form({ token: (t.refresh ?? t.access)! })] : null),
};

const own = (_d: ConnectionDef, list: string[]) => list;
const googleScopes = (_d: ConnectionDef, list: string[]) => ["openid", "email", ...list.map((s) => (s.startsWith("http") ? s : `https://www.googleapis.com/auth/${s}`))];
/** DocuSign's OAuth host differs between the developer sandbox and live accounts. */
export const DOCUSIGN_HOST = process.env.DOCUSIGN_ENV === "production" ? "account.docusign.com" : "account-d.docusign.com";

export const OAUTH_PROVIDERS: Record<string, OAuthProvider> = {
  google: {
    envPrefix: "GOOGLE", authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopeSep: " ",
    scopes: googleScopes, incremental: "google",
    extra: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" }, revoke: GOOGLE_REVOKE,
  },
  // Classroom (Vixi AI for Education) is its own connection on the same Google OAuth app: incremental consent, so only
  // teachers who use Classroom see its (sensitive) scopes and existing Google users are not asked to reconnect.
  // include_granted_scopes makes its token carry the user's earlier Google grants too.
  google_classroom: {
    envPrefix: "GOOGLE", authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopeSep: " ",
    scopes: googleScopes,
    extra: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" }, callback: "google", revoke: GOOGLE_REVOKE,
  },
  microsoft: {
    envPrefix: "MICROSOFT", authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token", scopeSep: " ",
    scopes: (_d, list) => ["openid", "email", "offline_access", ...list],
  },
  slack: {
    envPrefix: "SLACK", authUrl: "https://slack.com/oauth/v2/authorize", tokenUrl: "https://slack.com/api/oauth.v2.access",
    scopeParam: "user_scope", scopeSep: ",", scopes: own,
    revoke: { scope: "shared", request: (t) => (t.access ? ["https://slack.com/api/auth.revoke", bearer(t.access)] : null) },
  },
  spotify: {
    envPrefix: "SPOTIFY", authUrl: "https://accounts.spotify.com/authorize", tokenUrl: "https://accounts.spotify.com/api/token", scopeSep: " ",
    scopes: own, profile: { url: "https://api.spotify.com/v1/me", fields: ["email", "display_name", "id"] },
  },
  github: {
    envPrefix: "GITHUB", authUrl: "https://github.com/login/oauth/authorize", tokenUrl: "https://github.com/login/oauth/access_token", scopeSep: " ",
    scopes: own, profile: { url: "https://api.github.com/user", fields: ["login"] },
    // Per token: DELETE …/grant would end every token this GitHub user gave the app (other Vixi accounts, staging/prod).
    revoke: {
      scope: "token",
      request: (t, c) => (t.access ? [`https://api.github.com/applications/${encodeURIComponent(c.clientId)}/token`, {
        method: "DELETE", body: JSON.stringify({ access_token: t.access }),
        headers: { authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "VixiAI" },
      }] : null),
    },
  },
  // Same Google OAuth client as `google`, separate grant so Google users aren't asked to reconnect for YouTube.
  youtube: {
    envPrefix: "GOOGLE", callback: "google", authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopeSep: " ",
    scopes: googleScopes,
    extra: { access_type: "offline", prompt: "consent" }, revoke: GOOGLE_REVOKE,
  },
  notion: {
    envPrefix: "NOTION", authUrl: "https://api.notion.com/v1/oauth/authorize", tokenUrl: "https://api.notion.com/v1/oauth/token", scopeSep: " ",
    scopes: own, extra: { owner: "user" }, clientAuth: "basic", tokenBody: "json", tokenAccount: ["workspace_name", "owner.user.person.email", "owner.user.name"],
  },
  discord: {
    envPrefix: "DISCORD", authUrl: "https://discord.com/oauth2/authorize", tokenUrl: "https://discord.com/api/oauth2/token", scopeSep: " ",
    scopes: own, profile: { url: "https://discord.com/api/users/@me", fields: ["username"] },
  },
  dropbox: {
    envPrefix: "DROPBOX", authUrl: "https://www.dropbox.com/oauth2/authorize", tokenUrl: "https://api.dropboxapi.com/oauth2/token", scopeSep: " ",
    scopes: own, extra: { token_access_type: "offline" }, incremental: "dropbox",
    profile: { url: "https://api.dropboxapi.com/2/users/get_current_account", method: "POST", fields: ["email", "name.display_name"] },
    revoke: { scope: "token", request: (t) => (t.access ? ["https://api.dropboxapi.com/2/auth/token/revoke", bearer(t.access)] : null) },
  },
  linear: {
    envPrefix: "LINEAR", authUrl: "https://linear.app/oauth/authorize", tokenUrl: "https://api.linear.app/oauth/token", scopeSep: ",",
    scopes: own, extra: { prompt: "consent" },
    profile: { url: "https://api.linear.app/graphql", method: "POST", body: JSON.stringify({ query: "{ viewer { email name } }" }), headers: { "content-type": "application/json" }, fields: ["data.viewer.email", "data.viewer.name"] },
  },
  todoist: {
    envPrefix: "TODOIST", authUrl: "https://todoist.com/oauth/authorize", tokenUrl: "https://todoist.com/oauth/access_token", scopeSep: ",",
    scopes: own, profile: { url: "https://api.todoist.com/api/v1/user", fields: ["email", "full_name"] },
  },
  zoom: {
    // Zoom grants the scopes configured on the app; none are sent.
    envPrefix: "ZOOM", authUrl: "https://zoom.us/oauth/authorize", tokenUrl: "https://zoom.us/oauth/token", scopeSep: " ",
    scopes: own, clientAuth: "basic", profile: { url: "https://api.zoom.us/v2/users/me", fields: ["email", "display_name"] },
  },
  atlassian: {
    envPrefix: "ATLASSIAN", authUrl: "https://auth.atlassian.com/authorize", tokenUrl: "https://auth.atlassian.com/oauth/token", scopeSep: " ",
    scopes: (_d, list) => [...list, "offline_access"], extra: { audience: "api.atlassian.com", prompt: "consent" },
    profile: { url: "https://api.atlassian.com/me", fields: ["email", "name"] },
  },
  gitlab: {
    envPrefix: "GITLAB", authUrl: "https://gitlab.com/oauth/authorize", tokenUrl: "https://gitlab.com/oauth/token", scopeSep: " ",
    scopes: own, profile: { url: "https://gitlab.com/api/v4/user", fields: ["username"] },
    revoke: {
      scope: "token",
      request: (t, c) => (t.access ?? t.refresh ? ["https://gitlab.com/oauth/revoke", form({ token: (t.access ?? t.refresh)!, client_id: c.clientId, client_secret: c.clientSecret })] : null),
    },
  },
  figma: {
    envPrefix: "FIGMA", authUrl: "https://www.figma.com/oauth", tokenUrl: "https://api.figma.com/v1/oauth/token", refreshUrl: "https://api.figma.com/v1/oauth/refresh", scopeSep: " ",
    scopes: own, clientAuth: "basic", profile: { url: "https://api.figma.com/v1/me", fields: ["email", "handle"] },
  },
  strava: {
    envPrefix: "STRAVA", authUrl: "https://www.strava.com/oauth/authorize", tokenUrl: "https://www.strava.com/oauth/token", scopeSep: ",",
    scopes: own, extra: { approval_prompt: "auto" }, tokenAccount: ["athlete.username", "athlete.firstname"],
  },
  reddit: {
    envPrefix: "REDDIT", authUrl: "https://www.reddit.com/api/v1/authorize", tokenUrl: "https://www.reddit.com/api/v1/access_token", scopeSep: " ",
    scopes: own, extra: { duration: "permanent" }, clientAuth: "basic", profile: { url: "https://oauth.reddit.com/api/v1/me", fields: ["name"] },
  },
  box: {
    envPrefix: "BOX", authUrl: "https://account.box.com/api/oauth2/authorize", tokenUrl: "https://api.box.com/oauth2/token", scopeSep: " ",
    scopes: own, profile: { url: "https://api.box.com/2.0/users/me", fields: ["login", "name"] },
  },
  asana: {
    envPrefix: "ASANA", authUrl: "https://app.asana.com/-/oauth_authorize", tokenUrl: "https://app.asana.com/-/oauth_token", scopeSep: " ",
    scopes: own, tokenAccount: ["data.email", "data.name"],
  },
  x: {
    envPrefix: "X", authUrl: "https://x.com/i/oauth2/authorize", tokenUrl: "https://api.x.com/2/oauth2/token", scopeSep: " ",
    scopes: own, clientAuth: "basic", profile: { url: "https://api.x.com/2/users/me", fields: ["data.username"] },
  },
  airtable: {
    envPrefix: "AIRTABLE", authUrl: "https://airtable.com/oauth2/v1/authorize", tokenUrl: "https://airtable.com/oauth2/v1/token", scopeSep: " ",
    scopes: own, clientAuth: "basic", profile: { url: "https://api.airtable.com/v0/meta/whoami", fields: ["email", "id"] },
  },
  calendly: {
    envPrefix: "CALENDLY", authUrl: "https://auth.calendly.com/oauth/authorize", tokenUrl: "https://auth.calendly.com/oauth/token", scopeSep: " ",
    scopes: own, profile: { url: "https://api.calendly.com/users/me", fields: ["resource.email", "resource.name"] },
  },
  hubspot: {
    envPrefix: "HUBSPOT", authUrl: "https://app.hubspot.com/oauth/authorize", tokenUrl: "https://api.hubapi.com/oauth/v1/token", scopeSep: " ",
    scopes: own,
  },
  oura: {
    envPrefix: "OURA", authUrl: "https://cloud.ouraring.com/oauth/authorize", tokenUrl: "https://api.ouraring.com/oauth/token", scopeSep: " ",
    scopes: own, profile: { url: "https://api.ouraring.com/v2/usercollection/personal_info", fields: ["email"] },
  },
  miro: {
    envPrefix: "MIRO", authUrl: "https://miro.com/oauth/authorize", tokenUrl: "https://api.miro.com/v1/oauth/token", scopeSep: " ",
    scopes: own, profile: { url: "https://api.miro.com/v1/oauth-token", fields: ["user.name", "team.name"] },
  },
  canva: {
    envPrefix: "CANVA", authUrl: "https://www.canva.com/api/oauth/authorize", tokenUrl: "https://api.canva.com/rest/v1/oauth/token", scopeSep: " ",
    scopes: own, clientAuth: "basic", profile: { url: "https://api.canva.com/rest/v1/users/me/profile", fields: ["profile.display_name"] },
  },
  // Business apps
  salesforce: {
    envPrefix: "SALESFORCE", authUrl: "https://login.salesforce.com/services/oauth2/authorize", tokenUrl: "https://login.salesforce.com/services/oauth2/token",
    scopeSep: " ", scopes: own, assumeExpiresIn: 3600, profile: { url: "https://login.salesforce.com/services/oauth2/userinfo", fields: ["email", "preferred_username"] },
  },
  quickbooks: {
    envPrefix: "QUICKBOOKS", authUrl: "https://appcenter.intuit.com/connect/oauth2", tokenUrl: "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
    scopeSep: " ", scopes: own, clientAuth: "basic", callbackParams: ["realmId"],
  },
  xero: {
    envPrefix: "XERO", authUrl: "https://login.xero.com/identity/connect/authorize", tokenUrl: "https://identity.xero.com/connect/token",
    scopeSep: " ", scopes: own, clientAuth: "basic",
  },
  pipedrive: {
    envPrefix: "PIPEDRIVE", authUrl: "https://oauth.pipedrive.com/oauth/authorize", tokenUrl: "https://oauth.pipedrive.com/oauth/token",
    scopeSep: " ", scopes: own, clientAuth: "basic", tokenAccount: ["api_domain"],
  },
  mailchimp: {
    envPrefix: "MAILCHIMP", authUrl: "https://login.mailchimp.com/oauth2/authorize", tokenUrl: "https://login.mailchimp.com/oauth2/token",
    scopeSep: " ", scopes: own, profile: { url: "https://login.mailchimp.com/oauth2/metadata", scheme: "OAuth", fields: ["login.email", "accountname"] },
  },
  intercom: {
    envPrefix: "INTERCOM", authUrl: "https://app.intercom.com/oauth", tokenUrl: "https://api.intercom.io/auth/eagle/token",
    scopeSep: " ", scopes: own, profile: { url: "https://api.intercom.io/me", fields: ["email", "name"] },
  },
  monday: {
    envPrefix: "MONDAY", authUrl: "https://auth.monday.com/oauth2/authorize", tokenUrl: "https://auth.monday.com/oauth2/token", scopeSep: " ", scopes: own,
    profile: { url: "https://api.monday.com/v2", method: "POST", body: JSON.stringify({ query: "{ me { email name } }" }), headers: { "content-type": "application/json" }, fields: ["data.me.email", "data.me.name"] },
  },
  clickup: {
    envPrefix: "CLICKUP", authUrl: "https://app.clickup.com/api", tokenUrl: "https://api.clickup.com/api/v2/oauth/token", scopeSep: " ", scopes: own,
    profile: { url: "https://api.clickup.com/api/v2/user", scheme: "", fields: ["user.email", "user.username"] },
  },
  docusign: {
    // Developer (demo) environment until the app passes DocuSign's go-live review; then set DOCUSIGN_ENV=production for account.docusign.com.
    envPrefix: "DOCUSIGN", authUrl: `https://${DOCUSIGN_HOST}/oauth/auth`, tokenUrl: `https://${DOCUSIGN_HOST}/oauth/token`,
    scopeSep: " ", scopes: own, clientAuth: "basic", profile: { url: `https://${DOCUSIGN_HOST}/oauth/userinfo`, fields: ["email", "name"] },
  },
  typeform: {
    envPrefix: "TYPEFORM", authUrl: "https://api.typeform.com/oauth/authorize", tokenUrl: "https://api.typeform.com/oauth/token",
    scopeSep: " ", scopes: own, profile: { url: "https://api.typeform.com/me", fields: ["email", "alias"] },
  },
};

/** Reads `a.b.c` from a JSON value; strings only. */
export function pick(obj: unknown, path: string): string | null {
  let v: unknown = obj;
  for (const k of path.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" && v ? v : null;
}

/** Token endpoint request with the provider's client-auth style and encoding. */
export function tokenRequest(provider: OAuthProvider, creds: { clientId: string; clientSecret: string }, params: Record<string, string>): RequestInit {
  const headers: Record<string, string> = { accept: "application/json" };
  const body: Record<string, string> = { ...params };
  if (provider.clientAuth === "basic") headers.authorization = `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString("base64")}`;
  else { body.client_id = creds.clientId; body.client_secret = creds.clientSecret; }
  if (provider.tokenBody === "json") return { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) };
  return { method: "POST", headers: { ...headers, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) };
}

export function oauthCredentials(env: Env, provider: OAuthProvider) {
  const id = env[`${provider.envPrefix}_CLIENT_ID` as keyof Env] as string | undefined;
  const secret = env[`${provider.envPrefix}_CLIENT_SECRET` as keyof Env] as string | undefined;
  return id && secret ? { clientId: id, clientSecret: secret } : null;
}

export const findDef = (id: string) => CONNECTIONS.find((c) => c.id === id);
/** Redirect URI registered with the provider for this OAuth connection. */
export const oauthRedirectUri = (env: Env, connectionId: string) =>
  `${env.HERMES_API_URL}/v1/oauth/callback/${OAUTH_PROVIDERS[connectionId]?.callback ?? connectionId}`;
/** OAuth connections whose flows land on `/v1/oauth/callback/<callbackId>`. */
export const connectionsForCallback = (callbackId: string) =>
  Object.entries(OAUTH_PROVIDERS).filter(([id, p]) => (p.callback ?? id) === callbackId).map(([id]) => id);

/** Edge path (under `{edge}`) the client drives QR linking through: POST start · GET status · DELETE cancel/unlink. */
export const QR_LINK_PATHS: Record<string, string> = {
  whatsapp: "/u/hermes-cloud/whatsapp/link",
  telegram_account: "/u/hermes-cloud/telegram/link",
};
export const QR_LINK_MESSAGES: Record<string, string> = {
  whatsapp: "On your phone open WhatsApp → Settings → Linked devices → Link a device, then scan this code. "
    + "Vixi can then read your chats and send messages when you ask (it shows you each message first). "
    + "You command Vixi only from your own \"Message yourself\" chat; it never replies to your contacts on its own.",
  telegram_account: "On your phone open Telegram → Settings → Devices → Link Desktop Device, then scan this code. "
    + "Vixi can then read your Telegram chats and send messages when you ask (it shows you each message first). "
    + "Incoming messages never make Vixi act or reply.",
};
/** @deprecated kept for older imports; WhatsApp's message. */
export const QR_LINK_MESSAGE = QR_LINK_MESSAGES.whatsapp!;

export function isConfigured(env: Env, def: ConnectionDef): boolean {
  switch (def.auth) {
    case "oauth": { const p = OAUTH_PROVIDERS[def.id]; return !!p && !!oauthCredentials(env, p); }
    // WhatsApp links on the user's own instance (hermes-cloud-agent runs the Baileys bridge's QR pairing).
    // Signal needs signal-cli, which the instance image doesn't ship yet.
    // Telegram account (Telethon QR login) needs the deployment's Telegram API app (my.telegram.org).
    case "qr_link": return def.id === "whatsapp" || (def.id === "telegram_account" && !!env.TELEGRAM_API_ID && !!env.TELEGRAM_API_HASH);
    default: return true;
  }
}

/**
 * Browser connections (auth "extension", docs/BROWSER.md) are derived from paired devices, never stored:
 * `chrome` = a non-revoked platform-browser device whose pairing os is Chromium-family (chrome, edge, brave, arc, chromium);
 * `safari` = one whose os is `safari` (a future Safari Web Extension). Safari through `vixi-node` on a Mac is a capability
 * of that computer's node, which only the instance sees, so control reports it under Computers, not here.
 */
export const browserMatches = (connectionId: string, os: string | null) =>
  connectionId === "chrome" ? isChromiumOs(os) : connectionId === "safari" ? os === "safari" : false;

/** `publicKey` of the platform's own runtime devices (teammates, workflows): not computers the user paired. */
export const PLATFORM_HELD = "platform-held";

/** Computers the user paired with `vixi-node login`. */
export async function pairedNodes(ctx: Ctx, userId: string) {
  return ctx.db.select({ id: devices.id, name: devices.name }).from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.platform, "node"), ne(devices.publicKey, PLATFORM_HELD), isNull(devices.revokedAt)));
}

export async function browserDevices(ctx: Ctx, userId: string) {
  return ctx.db.select({ id: devices.id, name: devices.name, os: devices.os, lastSeenAt: devices.lastSeenAt }).from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.platform, "browser"), isNull(devices.revokedAt)));
}

/**
 * Connect flows live 15 minutes; once one can no longer finish it is marked expired and its PKCE verifier dropped.
 * Run by the minutely job. "Connecting…" itself is client-local (an open connect dialog), so no card is touched.
 */
export async function expireConnectionFlows(ctx: Ctx): Promise<number> {
  const now = new Date(ctx.clock.now());
  // A Telegram own-bot flow parks the pasted token in the vault until the owner taps Start: drop it with the flow.
  const parked = await ctx.db.select().from(connectionFlows).where(and(eq(connectionFlows.state, "pending"), eq(connectionFlows.kind, "telegram_bot"), lt(connectionFlows.expiresAt, now)));
  for (const f of parked) {
    const item = (f.data as { vaultItemId?: string }).vaultItemId;
    if (item && f.userId) await ctx.vault.delete(f.userId, item).catch(() => {});
  }
  const gone = await ctx.db.update(connectionFlows).set({ state: "expired", data: {} })
    .where(and(eq(connectionFlows.state, "pending"), lt(connectionFlows.expiresAt, now))).returning({ id: connectionFlows.id });
  return gone.length;
}

/** Connections that hold one vault item per entry (saved logins, one per site) instead of a single credential. */
export const MULTI_ITEM = new Set(["site_logins", "custom_api"]);

/** States the server stores; "connecting" only exists in a client while its connect dialog is open. */
export type StoredConnectionState = Exclude<ConnectionState, "connecting">;

export async function setConnection(ctx: Ctx, userId: string, connectionId: string, patch: { state: StoredConnectionState; account?: string | null; vaultItemId?: string | null; scopes?: string[] | null }) {
  const [prev] = await ctx.db.select().from(connections).where(and(eq(connections.userId, userId), eq(connections.connectionId, connectionId)));
  const values = {
    state: patch.state,
    account: patch.account === undefined ? prev?.account ?? null : patch.account,
    vaultItemId: patch.vaultItemId === undefined ? prev?.vaultItemId ?? null : patch.vaultItemId,
    // A new or cleared credential forgets the old grant unless the caller records the new one.
    scopes: patch.scopes !== undefined ? patch.scopes
      : patch.vaultItemId !== undefined && patch.vaultItemId !== (prev?.vaultItemId ?? null) ? null : prev?.scopes ?? null,
    updatedAt: new Date(ctx.clock.now()),
  };
  // Replacing or clearing the stored credential deletes the old vault item (nothing asks twice; nothing lingers).
  if (MULTI_ITEM.has(connectionId)) {
    // One vault item per site: a new login keeps the earlier ones (a repeat of the same site + username replaces it);
    // disconnecting removes them all.
    const mine = (await ctx.vault.list(userId)).filter((i) => i.service === connectionId);
    const drop = patch.vaultItemId === null ? mine : mine.filter((i) => i.id !== values.vaultItemId && i.name === mine.find((n) => n.id === values.vaultItemId)?.name);
    for (const i of drop) await ctx.vault.delete(userId, i.id).catch(() => {});
  } else if (prev?.vaultItemId && prev.vaultItemId !== values.vaultItemId) await ctx.vault.delete(userId, prev.vaultItemId).catch(() => {});
  await ctx.db.insert(connections).values({ userId, connectionId, ...values })
    .onConflictDoUpdate({ target: [connections.userId, connections.connectionId], set: values });
  const def = findDef(connectionId);
  if (def) await ctx.events.event(userId, "connection", (await listConnections(ctx, userId)).find((c) => c.id === connectionId));
}

// ---- granted OAuth scopes (access.ts decides what they allow)
const IMPLICIT_SCOPES = new Set(["openid", "email", "profile", "offline_access"]);
export const normalizeScope = normScope;
/** Scopes a provider granted, from its token response values (Slack user tokens nest them under authed_user). */
export function grantedScopes(values: Record<string, unknown>): string[] | null {
  let raw: unknown = values.scope;
  if (values.authed_user !== undefined) {
    // Slack user-token installs: the top-level scope (if any) is the bot's; the user's grant is nested.
    let au: unknown = values.authed_user;
    if (typeof au === "string") { try { au = JSON.parse(au); } catch { au = null; } }
    const nested = au && typeof au === "object" ? (au as { scope?: unknown }).scope : undefined;
    if (typeof nested === "string") raw = nested;
  }
  if (typeof raw !== "string" || !raw.trim()) return null;
  return [...new Set(raw.split(/[\s,]+/).filter(Boolean).map(normalizeScope))].sort();
}
/** The URL-ready scope list for a first connect or an upgrade (`add`: a capability id, or "base" for the read set). */
export function oauthScopes(def: ConnectionDef, provider: OAuthProvider, opts: { add?: string; granted?: string[] | null; only?: string } = {}): string[] {
  return provider.scopes(def, requestScopes(def, { ...opts, incremental: !!provider.incremental }));
}
/**
 * Scopes of the first-connect set that the stored grant lacks; [] when complete or unknown. Only Google Classroom (edu
 * LMS status) uses this: OAuth connections with `access` report per-capability state instead and never ask to reconnect.
 */
export function missingScopes(def: ConnectionDef, granted: string[] | null | undefined): string[] {
  const provider = OAUTH_PROVIDERS[def.id];
  if (!provider || !granted || granted.includes("?")) return [];
  const have = new Set(granted.map(normalizeScope));
  return oauthScopes(def, provider).map(normalizeScope).filter((s) => !IMPLICIT_SCOPES.has(s) && !have.has(s));
}

// ---- site accounts (auth "site_account", docs/SHOPPING.md): a store's sign-in kept as a Saved site login
const hostOf = (u: string) => { try { return new URL(u.includes("://") ? u : `https://${u}`).hostname.toLowerCase(); } catch { return ""; } };
const bare = (h: string) => h.replace(/^www\./, "");
/** The site_account definition a saved login (its origin or site host) belongs to, if any. */
export function siteAccountFor(siteOrOrigin: string | null | undefined): ConnectionDef | undefined {
  const h = bare(hostOf(siteOrOrigin ?? ""));
  if (!h) return undefined;
  return CONNECTIONS.find((d) => d.auth === "site_account" && (d.sites ?? []).some((s) => bare(hostOf(s)) === h));
}
/** Every host a site account's login is filled on (regional sites and the sign-in host). */
export const siteAccountHosts = (def: ConnectionDef) => [...new Set((def.sites ?? []).map((s) => bare(hostOf(s))).filter(Boolean))];
/** Saved site logins (vault metadata, no secrets) that belong to this site account. */
export async function siteAccountItems(ctx: Ctx, userId: string, def: ConnectionDef, items?: Awaited<ReturnType<Ctx["vault"]["list"]>>) {
  const all = items ?? await ctx.vault.list(userId);
  return all.filter((i) => i.service === "site_logins" && siteAccountFor(i.origin)?.id === def.id);
}

export async function listConnections(ctx: Ctx, userId: string): Promise<Connection[]> {
  const rows = await ctx.db.select().from(connections).where(eq(connections.userId, userId));
  // Grants stored before scopes were recorded: read them once from the token kept in the vault.
  for (const r of rows) {
    const def = findDef(r.connectionId);
    if (def?.auth !== "oauth" || r.scopes || !r.vaultItemId || r.state === "not_connected") continue;
    const item = await ctx.vault.get(userId, r.vaultItemId, { kinds: ["user"] }).catch(() => null);
    r.scopes = (item && grantedScopes(item.values)) ?? ["?"];
    await ctx.db.update(connections).set({ scopes: r.scopes }).where(eq(connections.id, r.id));
  }
  const byId = new Map(rows.map((r) => [r.connectionId, r]));
  const nodes = await ctx.db.select({ name: devices.name }).from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.platform, "node"), ne(devices.publicKey, PLATFORM_HELD), isNull(devices.revokedAt)));
  const browsers = await browserDevices(ctx, userId);
  // Shopify (docs/SHOPIFY.md): the connection mirrors the default store; stores themselves live in shopify_stores.
  const [shop] = await ctx.db.select().from(shopifyStores)
    .where(and(eq(shopifyStores.userId, userId), ne(shopifyStores.state, "disconnected"))).orderBy(desc(shopifyStores.isDefault), shopifyStores.createdAt).limit(1);
  const siteItems = CONNECTIONS.some((d) => d.auth === "site_account") ? (await ctx.vault.list(userId)).filter((i) => i.service === "site_logins") : [];
  return CONNECTIONS.map((def) => {
    const r = byId.get(def.id);
    if (def.auth === "site_account") {
      // Connected = a Saved site login for one of the store's sites (from this card, the agent's sheet or the vault page).
      const mine = siteItems.filter((i) => siteAccountFor(i.origin)?.id === def.id);
      const names = [...new Set(mine.map((i) => i.name.includes(" · ") ? i.name.slice(i.name.indexOf(" · ") + 3) : i.name))];
      return {
        id: def.id, name: def.name, kind: def.auth, icon: def.icon, state: mine.length ? "connected" : "not_connected",
        account: names.length ? names.join(", ") : null, unlocks: def.unlocks, configured: true,
        ...(def.help ? { help: def.help } : {}), ...(def.category ? { category: def.category } : {}),
      };
    }
    let state: ConnectionState = r?.state ?? "not_connected";
    let account = r?.account ?? null;
    if (def.auth === "node_pair") {
      state = nodes.length ? "connected" : "not_connected";
      account = nodes.length ? nodes.map((n) => n.name).join(", ") : null;
    }
    if (def.auth === "extension") {
      const mine = browsers.filter((b) => browserMatches(def.id, b.os));
      state = mine.length ? "connected" : "not_connected";
      // The most recently linked browsers first, at most two by name: every re-install is a new device, and a line naming all of them is noise.
      const recent = [...mine].sort((a, b) => (b.lastSeenAt?.getTime() ?? 0) - (a.lastSeenAt?.getTime() ?? 0));
      account = recent.length ? recent.slice(0, 2).map((b) => b.name).join(", ") + (recent.length > 2 ? ` +${recent.length - 2}` : "") : null;
    }
    if (def.auth === "shop_install") {
      state = shop ? (shop.state === "needs_attention" ? "needs_attention" : "connected") : "not_connected";
      account = shop?.shop ?? null;
      const gap = shop ? shopifyMissingScopes(shop.scopes) : [];
      return {
        id: def.id, name: def.name, kind: def.auth, icon: def.icon, state, account, unlocks: def.unlocks, configured: true,
        ...(shop && (gap.length || shop.state === "needs_attention") ? { needsReconnect: true, missingScopes: gap } : {}),
      };
    }
    // Least privilege (UX-CONN-6): what the grant allows, per capability. A read capability the user unticked at consent
    // shows as "some access off" (their choice); write ones are asked for in chat when first needed. Never "reconnect".
    const held = state === "connected" || state === "needs_attention";
    const access = def.auth === "oauth" && def.access?.length && held ? accessState(def, r?.scopes) : undefined;
    const limited = !!access && isLimited(access);
    return {
      id: def.id, name: def.name, kind: def.auth, icon: def.icon, state, account, unlocks: def.unlocks,
      configured: isConfigured(ctx.env, def), ...(def.fields ? { fields: def.fields } : {}), ...(def.help ? { help: def.help } : {}),
      ...(access ? { access } : {}), ...(limited ? { limited: true } : {}),
    };
  });
}

const REFRESH_SKEW_MS = 2 * 60_000;

/**
 * OAuth access tokens from Google, Microsoft and Spotify expire after ~1 h. When an instance reads a connection's
 * vault item, refresh it first if it is (nearly) expired and a refresh_token is stored. Returns the values to hand out.
 * `force` refreshes even when the token looks fresh (the provider answered 401), still behind the refresh lock.
 */
export async function freshOAuthValues(ctx: Ctx, userId: string, itemId: string, item: { service: string; values: Record<string, string> }, opts: { force?: boolean } = {}) {
  const provider = OAUTH_PROVIDERS[item.service];
  const v = item.values;
  const creds = provider && oauthCredentials(ctx.env, provider);
  if (!creds || !v.refresh_token || !v.expires_in || !v.obtained_at) return v;
  const expiresAt = Date.parse(v.obtained_at) + Number(v.expires_in) * 1000;
  if (!opts.force && (!Number.isFinite(expiresAt) || expiresAt - REFRESH_SKEW_MS > ctx.clock.now())) return v;
  // Some providers (Spotify, Xero, Notion...) rotate single-use refresh tokens: two concurrent refreshes would burn the
  // grant. One refresher per vault item; the others wait for its result.
  const lockKey = `${CHANNEL_PREFIX}:oauth-refresh:${itemId}`;
  const holder = randomUUID();
  const got = await ctx.redis.set(lockKey, holder, "PX", 20_000, "NX").catch(() => "OK");
  if (got !== "OK") {
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const cur = (await ctx.vault.get(userId, itemId).catch(() => null))?.values;
      if (cur && cur.obtained_at !== v.obtained_at) return cur;
      if (!(await ctx.redis.exists(lockKey).catch(() => 0))) break;
    }
    return v;
  }
  try {
    // Another request may have refreshed between our read and taking the lock.
    const latest = (await ctx.vault.get(userId, itemId).catch(() => null))?.values;
    if (latest && latest.obtained_at !== v.obtained_at) return latest;
    // Ends well inside the lock's 20 s, so no second refresher can start while this one may still use the token.
    const res = await ctx.fetch(provider.refreshUrl ?? provider.tokenUrl, { ...tokenRequest(provider, creds, { ...(provider.refreshUrl ? {} : { grant_type: "refresh_token" }), refresh_token: v.refresh_token }), signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!res) return v;
    const t = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof t.access_token !== "string") {
      // invalid_grant means the user revoked access; anything else is treated as transient.
      if (t.error === "invalid_grant") await setConnection(ctx, userId, item.service, { state: "needs_attention" });
      return v;
    }
    const next: Record<string, string> = { ...v, obtained_at: new Date(ctx.clock.now()).toISOString() };
    for (const [k, val] of Object.entries(t)) if (val !== undefined && val !== null) next[k] = typeof val === "string" ? val : JSON.stringify(val);
    // A refresh may report a narrower `scope` than the grant (some providers echo only part of it): keep the stored one
    // unless the new one covers it, so the agent's access check never loses an upgrade.
    if (v.scope && next.scope !== v.scope) {
      const before = grantedScopes({ scope: v.scope }) ?? [];
      const after = new Set(grantedScopes({ scope: next.scope }) ?? []);
      if (!before.every((s) => after.has(s))) next.scope = v.scope;
    }
    await ctx.vault.replace(userId, itemId, next);
    return next;
  } finally { await ctx.redis.eval(RELEASE_LOCK, 1, lockKey, holder).catch(() => undefined); }
}
/** Deletes the lock only while this holder still owns it. */
const RELEASE_LOCK = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/** Connection ids on the same OAuth client as this one (google → google, google_classroom, youtube): one grant at the provider. */
export const oauthFamily = (connectionId: string) => {
  const p = OAUTH_PROVIDERS[connectionId];
  return p ? Object.keys(OAUTH_PROVIDERS).filter((id) => OAUTH_PROVIDERS[id]!.envPrefix === p.envPrefix) : [];
};

/** What happened at the provider when a credential ended (recorded in the `connection.disconnect` audit). */
export type RevokeOutcome = "revoked" | "failed" | "unsupported" | "skipped_shared" | "skipped_env";

/**
 * Ends a stored OAuth credential at the provider, never one that another connection still uses. Best effort and
 * bounded (5 s): a provider that is down or has no revoke API never blocks the caller, and it never throws.
 * Shared grants (Google, Slack) are revoked only when the deployment owns its OAuth apps (OAUTH_REVOKE_SHARED_GRANTS)
 * and no other live row, in any account of this database, holds a credential from the same client for the same
 * provider account. An unknown account counts as a holder: never revoke on doubt.
 */
export async function revokeCredential(ctx: Ctx, c: { userId: string; connectionId: string; vaultItemId: string | null; account: string | null; excludeRowIds?: string[] }): Promise<RevokeOutcome> {
  try {
    const provider = OAUTH_PROVIDERS[c.connectionId];
    const creds = provider && oauthCredentials(ctx.env, provider);
    if (!c.vaultItemId || !provider?.revoke || !creds) return "unsupported";
    const v = (await ctx.vault.get(c.userId, c.vaultItemId, { kinds: ["user"] }).catch(() => null))?.values;
    const req = v ? provider.revoke.request({ access: v.access_token || undefined, refresh: v.refresh_token || undefined }, creds) : null;
    if (!req) return "unsupported";
    if (provider.revoke.scope === "shared") {
      if (!ctx.env.OAUTH_REVOKE_SHARED_GRANTS) return "skipped_env";
      const holders = await ctx.db.select({ id: connections.id, account: connections.account }).from(connections).where(and(
        inArray(connections.connectionId, oauthFamily(c.connectionId)), isNotNull(connections.vaultItemId),
        inArray(connections.state, ["connected", "needs_attention"]),
        or(ne(connections.userId, c.userId), ne(connections.connectionId, c.connectionId)),
        ...(c.excludeRowIds?.length ? [notInArray(connections.id, c.excludeRowIds)] : []),
      ));
      const mine = c.account?.toLowerCase();
      if (holders.some((h) => !mine || !h.account || h.account.toLowerCase() === mine)) return "skipped_shared";
    }
    const res = await ctx.fetch(req[0], { ...req[1], signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      // Slack answers 200 { ok: false } on errors; a token that no longer works counts as ended.
      const body = (await res.json().catch(() => null)) as { ok?: unknown; error?: unknown } | null;
      return body?.ok === false && !["invalid_auth", "token_revoked", "account_inactive"].includes(String(body.error)) ? "failed" : "revoked";
    }
    // Already dead at the provider (the user revoked it there, or it expired): nothing left to end.
    if (res.status === 404) return "revoked";
    if (res.status === 400) {
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      if (body.error === "invalid_token") return "revoked";
    }
    return "failed";
  } catch { return "failed"; }
}

/** Best-effort account label from the provider's profile endpoint; null on any failure. */
export async function oauthAccountLabel(ctx: Ctx, provider: OAuthProvider, accessToken: string): Promise<string | null> {
  const p = provider.profile;
  if (!p) return null;
  try {
    const r = await ctx.fetch(p.url, {
      method: p.method ?? "GET", ...(p.body ? { body: p.body } : {}),
      headers: { authorization: p.scheme === undefined ? `Bearer ${accessToken}` : `${p.scheme} ${accessToken}`.trim(), accept: "application/json", "user-agent": "VixiAI", ...(p.headers ?? {}) },
    });
    if (!r.ok) return null;
    const j = (await r.json()) as unknown;
    for (const f of p.fields) { const v = pick(j, f); if (v) return v.slice(0, 120); }
  } catch { /* label is cosmetic */ }
  return null;
}
