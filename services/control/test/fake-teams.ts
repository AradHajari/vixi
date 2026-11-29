// Fake Microsoft identity + Bot Connector for the Teams app tests: a local JWKS (keys endorsed for msteams) behind
// login.botframework.com's OpenID metadata, the client-credentials token endpoint, and a Bot Connector service that
// records every activity the bot sends and serves rosters.
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { json } from "./helpers";

export const SERVICE_URL = "https://smba.trafficmanager.net/emea/";
export interface FakeAccount { id: string; aadObjectId: string; name: string; email?: string; tenantId?: string; userRole?: "user" | "guest" }

export class FakeTeams {
  accounts = new Map<string, FakeAccount>();
  rosters = new Map<string, string[]>();
  sent: Array<{ conversationId: string; replyToId: string | null; activity: Record<string, unknown> }> = [];
  dms: Array<{ userId: string; conversationId: string }> = [];
  tokenCalls = 0;
  jwksCalls = 0;
  private key!: CryptoKey;
  private other!: CryptoKey;
  jwk!: JWK;
  otherJwk!: JWK;

  constructor(readonly appId: string, readonly tenant: string) {}

  async init() {
    const a = await generateKeyPair("RS256", { extractable: true });
    const b = await generateKeyPair("RS256", { extractable: true });
    this.key = a.privateKey as CryptoKey;
    this.other = b.privateKey as CryptoKey;
    this.jwk = { ...(await exportJWK(a.publicKey)), kid: "k-msteams", use: "sig", endorsements: ["msteams", "skype"] } as JWK;
    // A real Bot Framework key, but not endorsed for msteams.
    this.otherJwk = { ...(await exportJWK(b.publicKey)), kid: "k-webchat", use: "sig", endorsements: ["webchat"] } as JWK;
    return this;
  }

  addAccount(a: FakeAccount) { this.accounts.set(a.id, { tenantId: this.tenant, userRole: "user", ...a }); }
  roster(id: string, members: string[]) { this.rosters.set(id, members); }
  reset() { this.sent = []; this.dms = []; }

  /** A Bot Connector token (overrides for the negative tests). */
  async token(o: { serviceUrl?: string; aud?: string; iss?: string; kid?: "k-msteams" | "k-webchat"; expSecondsAgo?: number; nowMs: number }) {
    const iat = Math.floor(o.nowMs / 1000);
    return new SignJWT({ serviceurl: o.serviceUrl ?? SERVICE_URL })
      .setProtectedHeader({ alg: "RS256", kid: o.kid ?? "k-msteams", typ: "JWT" })
      .setIssuer(o.iss ?? "https://api.botframework.com").setAudience(o.aud ?? this.appId)
      .setIssuedAt(iat - 60).setNotBefore(iat - 60).setExpirationTime(o.expSecondsAgo ? iat - o.expSecondsAgo : iat + 3600)
      .sign(o.kid === "k-webchat" ? this.other : this.key);
  }

  sentTo(conversationId: string) { return this.sent.filter((s) => s.conversationId === conversationId); }
  lastTo(conversationId: string) { return this.sentTo(conversationId).at(-1); }

  handler = async (url: string, init: RequestInit): Promise<Response> => {
    if (url === "https://login.botframework.com/v1/.well-known/openidconfiguration") {
      return json(200, { issuer: "https://api.botframework.com", jwks_uri: "https://login.botframework.com/v1/.well-known/keys", id_token_signing_alg_values_supported: ["RS256"] });
    }
    if (url === "https://login.botframework.com/v1/.well-known/keys") { this.jwksCalls++; return json(200, { keys: [this.jwk, this.otherJwk] }); }
    if (url.startsWith("https://login.microsoftonline.com/")) {
      this.tokenCalls++;
      const p = new URLSearchParams(String(init.body));
      if (p.get("client_id") !== this.appId || p.get("scope") !== "https://api.botframework.com/.default") return json(400, { error: "invalid_client" });
      return json(200, { access_token: "bot-connector-token", expires_in: 3600 });
    }
    if (!url.startsWith(SERVICE_URL)) throw new Error(`unexpected fetch ${url}`);
    if ((init.headers as Record<string, string>)?.authorization !== "Bearer bot-connector-token") return json(401, { error: "unauthorized" });
    const path = url.slice(SERVICE_URL.length - 1).split("?")[0]!;
    const method = init.method ?? "GET";
    let m = /^\/v3\/conversations\/([^/]+)\/activities(?:\/([^/]+))?$/.exec(path);
    if (m && method === "POST") {
      const conversationId = decodeURIComponent(m[1]!);
      this.sent.push({ conversationId, replyToId: m[2] ? decodeURIComponent(m[2]) : null, activity: JSON.parse(String(init.body)) });
      return json(201, { id: `act-${this.sent.length}` });
    }
    if (path === "/v3/conversations" && method === "POST") {
      const b = JSON.parse(String(init.body)) as { members: Array<{ id: string }>; tenantId: string };
      const userId = b.members[0]!.id;
      const conversationId = `a:dm-${userId}`;
      this.dms.push({ userId, conversationId });
      return json(200, { id: conversationId });
    }
    m = /^\/v3\/conversations\/([^/]+)\/pagedmembers$/.exec(path);
    if (m) {
      const r = this.rosters.get(decodeURIComponent(m[1]!));
      if (!r) return json(404, { error: "not found" });
      return json(200, { members: r.map((id) => this.accounts.get(id)).filter(Boolean) });
    }
    m = /^\/v3\/conversations\/([^/]+)\/members\/([^/]+)$/.exec(path);
    if (m) {
      const a = this.accounts.get(decodeURIComponent(m[2]!));
      return a ? json(200, a) : json(404, { error: "not found" });
    }
    return json(404, { error: `no route ${method} ${path}` });
  };
}
