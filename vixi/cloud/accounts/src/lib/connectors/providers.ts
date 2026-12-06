import { connectorFetch } from "./http";

/**
 * The OAuth apps Vixi registers with each provider. One app can serve several connectors (Google
 * serves Gmail, Calendar and Drive); each connection asks only for its connector's scopes.
 *
 * Credentials come from the environment: `CONNECTOR_<ENV>_CLIENT_ID` / `CONNECTOR_<ENV>_CLIENT_SECRET`,
 * falling back to the sign-in client where Vixi already has one (`GOOGLE_CLIENT_ID`). An app without
 * both is not configured, and its connectors are not offered. Every app redirects to one URL:
 * `<VIXI_BASE_URL>/api/connectors/oauth/callback`.
 */

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt?: number;
  tokenType?: string;
  scope?: string;
}

export interface Identity {
  label: string;
  providerAccountId?: string;
}

export interface Credentials {
  clientId: string;
  clientSecret: string;
}

export interface OAuthApp {
  id: string;
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Slack asks for a user token with `user_scope`. */
  scopeParam: "scope" | "user_scope";
  scopeSeparator: " " | ",";
  /** Scopes every connection of this app asks for (identity, refresh). */
  identityScopes: readonly string[];
  authorizeParams?: Readonly<Record<string, string>>;
  pkce: boolean;
  /** How the client authenticates at the token endpoint. */
  clientAuth: "body" | "basic";
  tokenBody: "form" | "json";
  /** Origins the app's tools may call with its token. */
  apiOrigins: readonly string[];
  /** Read the tokens from a token endpoint answer (Slack nests the user token). */
  readTokens?(body: Record<string, unknown>): TokenSet;
  identify(token: string, tokenResponse: Record<string, unknown>): Promise<Identity>;
  /** Best-effort revocation at the provider. Absent: the provider has no per-grant revocation. */
  revoke?(tokens: TokenSet, creds: Credentials): Promise<void>;
}

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function pick(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

async function getJson(url: string, token: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const res = await connectorFetch(url, {
    ...init,
    headers: { accept: "application/json", authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) },
  });
  if (!res.ok) throw new Error(`profile request failed (${res.status})`);
  return (await res.json()) as Record<string, unknown>;
}

export function standardTokens(body: Record<string, unknown>): TokenSet {
  const accessToken = str(body.access_token);
  if (!accessToken) throw new Error(str(body.error_description) ?? str(body.error) ?? "the provider returned no access token");
  const expiresIn = Number(body.expires_in);
  return {
    accessToken,
    refreshToken: str(body.refresh_token),
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined,
    tokenType: str(body.token_type),
    scope: str(body.scope),
  };
}

async function postBearer(url: string, token: string, body?: string): Promise<void> {
  await connectorFetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body,
  });
}

// ── the apps ──────────────────────────────────────────────────────────────────────────────────────

const google: OAuthApp = {
  id: "google",
  name: "Google",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  scopeParam: "scope",
  scopeSeparator: " ",
  identityScopes: ["openid", "email"],
  // offline + consent: a refresh token on every connection, not only the first.
  authorizeParams: { access_type: "offline", prompt: "consent" },
  pkce: true,
  clientAuth: "body",
  tokenBody: "form",
  apiOrigins: ["https://gmail.googleapis.com", "https://www.googleapis.com", "https://classroom.googleapis.com"],
  async identify(token) {
    const me = await getJson("https://openidconnect.googleapis.com/v1/userinfo", token);
    return { label: str(me.email) ?? "Google account", providerAccountId: str(me.sub) };
  },
  async revoke(tokens) {
    const token = tokens.refreshToken ?? tokens.accessToken;
    await connectorFetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
  },
};

const microsoft: OAuthApp = {
  id: "microsoft",
  name: "Microsoft",
  authorizeUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  scopeParam: "scope",
  scopeSeparator: " ",
  identityScopes: ["openid", "email", "offline_access", "User.Read"],
  authorizeParams: { prompt: "select_account" },
  pkce: true,
  clientAuth: "body",
  tokenBody: "form",
  apiOrigins: ["https://graph.microsoft.com"],
  async identify(token) {
    const me = await getJson("https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName", token);
    return { label: str(me.mail) ?? str(me.userPrincipalName) ?? "Microsoft account", providerAccountId: str(me.id) };
  },
  // Microsoft has no per-app revocation of delegated grants; deleting the stored tokens is the revocation.
};

const github: OAuthApp = {
  id: "github",
  name: "GitHub",
  authorizeUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  scopeParam: "scope",
  scopeSeparator: " ",
  identityScopes: ["read:user"],
  authorizeParams: { allow_signup: "false" },
  pkce: true,
  clientAuth: "body",
  tokenBody: "form",
  apiOrigins: ["https://api.github.com"],
  async identify(token) {
    const me = await getJson("https://api.github.com/user", token, { headers: { "x-github-api-version": "2022-11-28" } });
    return { label: str(me.login) ?? "GitHub account", providerAccountId: me.id === undefined ? undefined : String(me.id) };
  },
  async revoke(tokens, creds) {
    await connectorFetch(`https://api.github.com/applications/${encodeURIComponent(creds.clientId)}/grant`, {
      method: "DELETE",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ access_token: tokens.accessToken }),
    });
  },
};

const notion: OAuthApp = {
  id: "notion",
  name: "Notion",
  authorizeUrl: "https://api.notion.com/v1/oauth/authorize",
  tokenUrl: "https://api.notion.com/v1/oauth/token",
  scopeParam: "scope",
  scopeSeparator: " ",
  identityScopes: [],
  authorizeParams: { owner: "user" },
  pkce: false,
  clientAuth: "basic",
  tokenBody: "json",
  apiOrigins: ["https://api.notion.com"],
  async identify(_token, res) {
    const email = str(pick(res, "owner.user.person.email"));
    const workspace = str(res.workspace_name);
    const userId = str(pick(res, "owner.user.id"));
    const label = email && workspace ? `${email} (${workspace})` : (email ?? workspace ?? "Notion workspace");
    return { label, providerAccountId: [str(res.workspace_id), userId].filter(Boolean).join(":") || undefined };
  },
};

const slack: OAuthApp = {
  id: "slack",
  name: "Slack",
  authorizeUrl: "https://slack.com/oauth/v2/authorize",
  tokenUrl: "https://slack.com/api/oauth.v2.access",
  scopeParam: "user_scope",
  scopeSeparator: ",",
  identityScopes: [],
  pkce: false,
  clientAuth: "body",
  tokenBody: "form",
  apiOrigins: ["https://slack.com"],
  readTokens(body) {
    if (body.ok === false) throw new Error(str(body.error) ?? "Slack refused the authorization");
    const user = (body.authed_user ?? {}) as Record<string, unknown>;
    // A refresh with token rotation answers at the top level; the first exchange nests the user token.
    return standardTokens(str(user.access_token) ? user : body);
  },
  async identify(token) {
    const me = await getJson("https://slack.com/api/auth.test", token, { method: "POST" });
    if (me.ok === false) throw new Error(str(me.error) ?? "auth.test failed");
    const label = [str(me.user), str(me.team)].filter(Boolean).join(" @ ") || "Slack account";
    return { label, providerAccountId: [str(me.team_id), str(me.user_id)].filter(Boolean).join(":") || undefined };
  },
  async revoke(tokens) {
    await postBearer("https://slack.com/api/auth.revoke", tokens.accessToken);
  },
};

const linear: OAuthApp = {
  id: "linear",
  name: "Linear",
  authorizeUrl: "https://linear.app/oauth/authorize",
  tokenUrl: "https://api.linear.app/oauth/token",
  scopeParam: "scope",
  scopeSeparator: ",",
  identityScopes: ["read"],
  authorizeParams: { prompt: "consent" },
  pkce: true,
  clientAuth: "body",
  tokenBody: "form",
  apiOrigins: ["https://api.linear.app"],
  async identify(token) {
    const res = await connectorFetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ query: "{ viewer { id email name } }" }),
    });
    const viewer = pick(await res.json(), "data.viewer") as Record<string, unknown> | undefined;
    return { label: str(viewer?.email) ?? str(viewer?.name) ?? "Linear account", providerAccountId: str(viewer?.id) };
  },
  async revoke(tokens) {
    await postBearer("https://api.linear.app/oauth/revoke", tokens.accessToken);
  },
};

const dropbox: OAuthApp = {
  id: "dropbox",
  name: "Dropbox",
  authorizeUrl: "https://www.dropbox.com/oauth2/authorize",
  tokenUrl: "https://api.dropboxapi.com/oauth2/token",
  scopeParam: "scope",
  scopeSeparator: " ",
  identityScopes: ["account_info.read"],
  authorizeParams: { token_access_type: "offline" },
  pkce: true,
  clientAuth: "body",
  tokenBody: "form",
  apiOrigins: ["https://api.dropboxapi.com", "https://content.dropboxapi.com"],
  async identify(token) {
    const me = await getJson("https://api.dropboxapi.com/2/users/get_current_account", token, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "null",
    });
    return { label: str(me.email) ?? "Dropbox account", providerAccountId: str(me.account_id) };
  },
  async revoke(tokens) {
    await postBearer("https://api.dropboxapi.com/2/auth/token/revoke", tokens.accessToken, "null");
  },
};

const todoist: OAuthApp = {
  id: "todoist",
  name: "Todoist",
  authorizeUrl: "https://todoist.com/oauth/authorize",
  tokenUrl: "https://todoist.com/oauth/access_token",
  scopeParam: "scope",
  scopeSeparator: ",",
  identityScopes: [],
  pkce: false,
  clientAuth: "body",
  tokenBody: "form",
  apiOrigins: ["https://api.todoist.com"],
  async identify(token) {
    const me = await getJson("https://api.todoist.com/api/v1/user", token);
    return { label: str(me.email) ?? str(me.full_name) ?? "Todoist account", providerAccountId: me.id === undefined ? undefined : String(me.id) };
  },
};

const spotify: OAuthApp = {
  id: "spotify",
  name: "Spotify",
  authorizeUrl: "https://accounts.spotify.com/authorize",
  tokenUrl: "https://accounts.spotify.com/api/token",
  scopeParam: "scope",
  scopeSeparator: " ",
  identityScopes: ["user-read-email", "user-read-private"],
  pkce: true,
  clientAuth: "basic",
  tokenBody: "form",
  apiOrigins: ["https://api.spotify.com"],
  async identify(token) {
    const me = await getJson("https://api.spotify.com/v1/me", token);
    return { label: str(me.email) ?? str(me.display_name) ?? "Spotify account", providerAccountId: str(me.id) };
  },
};

/** The development OAuth provider (vixi/cloud/deploy/mock-oauth), offered only when CONNECTORS_MOCK_URL is set. */
function mockApp(): OAuthApp | undefined {
  const base = process.env.CONNECTORS_MOCK_URL?.trim().replace(/\/+$/, "");
  if (!base) return undefined;
  // The browser and the server may reach the mock at different addresses (compose: host vs network).
  const browserBase = process.env.CONNECTORS_MOCK_PUBLIC_URL?.trim().replace(/\/+$/, "") || base;
  return {
    id: "mock",
    name: "Mock",
    authorizeUrl: `${browserBase}/authorize`,
    tokenUrl: `${base}/token`,
    scopeParam: "scope",
    scopeSeparator: " ",
    identityScopes: ["profile"],
    pkce: true,
    clientAuth: "body",
    tokenBody: "form",
    apiOrigins: [new URL(base).origin],
    async identify(token) {
      const me = await getJson(`${base}/userinfo`, token);
      return { label: str(me.email) ?? "Mock account", providerAccountId: str(me.sub) };
    },
    async revoke(tokens) {
      await connectorFetch(`${base}/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: tokens.refreshToken ?? tokens.accessToken }).toString(),
      });
    },
  };
}

const APPS: Record<string, OAuthApp> = { google, microsoft, github, notion, slack, linear, dropbox, todoist, spotify };

/** Env prefixes, and the sign-in client a provider falls back to. */
const ENV: Record<string, { prefix: string; fallback?: string }> = {
  google: { prefix: "CONNECTOR_GOOGLE", fallback: "GOOGLE" },
  microsoft: { prefix: "CONNECTOR_MICROSOFT" },
  github: { prefix: "CONNECTOR_GITHUB" },
  notion: { prefix: "CONNECTOR_NOTION" },
  slack: { prefix: "CONNECTOR_SLACK" },
  linear: { prefix: "CONNECTOR_LINEAR" },
  dropbox: { prefix: "CONNECTOR_DROPBOX" },
  todoist: { prefix: "CONNECTOR_TODOIST" },
  spotify: { prefix: "CONNECTOR_SPOTIFY" },
  mock: { prefix: "CONNECTORS_MOCK" },
};

export function oauthApp(id: string): OAuthApp | undefined {
  return id === "mock" ? mockApp() : APPS[id];
}

const env = (name: string): string | undefined => process.env[name]?.trim() || undefined;

/** The app's client credentials, or undefined when the app is not configured on this deployment. */
export function credentials(id: string): Credentials | undefined {
  const names = ENV[id];
  if (!names || !oauthApp(id)) return undefined;
  const clientId = env(`${names.prefix}_CLIENT_ID`) ?? (names.fallback ? env(`${names.fallback}_CLIENT_ID`) : undefined);
  const clientSecret =
    env(`${names.prefix}_CLIENT_SECRET`) ?? (names.fallback ? env(`${names.fallback}_CLIENT_SECRET`) : undefined);
  if (id === "mock") return { clientId: clientId ?? "vixi-dev", clientSecret: clientSecret ?? "vixi-dev-secret" };
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

export function redirectUri(): string {
  return `${new URL(process.env.VIXI_BASE_URL ?? "http://localhost").origin}/api/connectors/oauth/callback`;
}

/** POST to the app's token endpoint with its client authentication. */
export async function tokenRequest(app: OAuthApp, creds: Credentials, fields: Record<string, string>): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { accept: "application/json" };
  const params: Record<string, string> = { ...fields };
  if (app.clientAuth === "basic") {
    headers.authorization = `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString("base64")}`;
  } else {
    params.client_id = creds.clientId;
    params.client_secret = creds.clientSecret;
  }
  let body: string;
  if (app.tokenBody === "json") {
    headers["content-type"] = "application/json";
    body = JSON.stringify(params);
  } else {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(params).toString();
  }
  const res = await connectorFetch(app.tokenUrl, { method: "POST", headers, body });
  const text = await res.text();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // GitHub answers form-encoded when Accept is ignored.
    parsed = Object.fromEntries(new URLSearchParams(text));
  }
  if (!res.ok) {
    const err = new TokenEndpointError(str(parsed.error) ?? `http_${res.status}`, str(parsed.error_description) ?? text.slice(0, 200));
    throw err;
  }
  return parsed;
}

export class TokenEndpointError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
  ) {
    super(`${error}: ${description}`);
  }

  /** The grant is gone for good: the user must connect again. */
  get grantRevoked(): boolean {
    return ["invalid_grant", "token_revoked"].includes(this.error);
  }
}

export function readTokens(app: OAuthApp, body: Record<string, unknown>): TokenSet {
  const error = str(body.error);
  if (error && !str(body.access_token)) throw new TokenEndpointError(error, str(body.error_description) ?? "");
  return app.readTokens ? app.readTokens(body) : standardTokens(body);
}
