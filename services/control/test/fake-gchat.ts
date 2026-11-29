// Fake Google for the Chat app tests: a local JWKS for chat@system.gserviceaccount.com, the service-account token
// endpoint, and the Chat API (messages recorded with thread / private viewer; space rosters).
import { decodeJwt, exportJWK, exportPKCS8, generateKeyPair, type JWK, SignJWT } from "jose";
import { json } from "./helpers";

export interface FakeChatUser { name: string; email: string; displayName: string; domainId: string; type?: "HUMAN" | "BOT" }

export class FakeGChat {
  users = new Map<string, FakeChatUser>();
  spaces = new Map<string, string[]>();
  messages: Array<{ space: string; thread: string | null; privateTo: string | null; body: Record<string, unknown> }> = [];
  tokenAssertions: Array<Record<string, unknown>> = [];
  private key!: CryptoKey;
  private rogue!: CryptoKey;
  jwk!: JWK;
  serviceAccountJson = "";

  constructor(readonly projectNumber: string) {}

  async init() {
    const a = await generateKeyPair("RS256", { extractable: true });
    const b = await generateKeyPair("RS256", { extractable: true });
    const sa = await generateKeyPair("RS256", { extractable: true });
    this.key = a.privateKey as CryptoKey;
    this.rogue = b.privateKey as CryptoKey;
    this.jwk = { ...(await exportJWK(a.publicKey)), kid: "chat-k1", use: "sig", alg: "RS256" } as JWK;
    this.serviceAccountJson = JSON.stringify({ type: "service_account", client_email: "tavix-chat@vixi-test-project.iam.gserviceaccount.com", private_key: await exportPKCS8(sa.privateKey), token_uri: "https://oauth2.googleapis.com/token" });
    return this;
  }
  addUser(u: FakeChatUser) { this.users.set(u.name, { type: "HUMAN", ...u }); }
  space(name: string, members: string[]) { this.spaces.set(name, members); }
  reset() { this.messages = []; }
  to(space: string) { return this.messages.filter((m) => m.space === space); }
  last(space: string) { return this.to(space).at(-1); }

  async token(o: { nowMs: number; aud?: string; iss?: string; rogue?: boolean }) {
    const iat = Math.floor(o.nowMs / 1000);
    return new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "chat-k1", typ: "JWT" })
      .setIssuer(o.iss ?? "chat@system.gserviceaccount.com").setAudience(o.aud ?? this.projectNumber).setIssuedAt(iat).setExpirationTime(iat + 3600)
      .sign(o.rogue ? this.rogue : this.key);
  }

  handler = async (url: string, init: RequestInit): Promise<Response> => {
    if (url === "https://www.googleapis.com/service_accounts/v1/jwk/chat@system.gserviceaccount.com") return json(200, { keys: [this.jwk] });
    if (url === "https://oauth2.googleapis.com/token") {
      const p = new URLSearchParams(String(init.body));
      if (p.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") return json(400, { error: "unsupported_grant_type" });
      const claims = decodeJwt(p.get("assertion")!);
      this.tokenAssertions.push(claims);
      if (claims.scope !== "https://www.googleapis.com/auth/chat.bot") return json(400, { error: "invalid_scope" });
      return json(200, { access_token: "chat-app-token", expires_in: 3600 });
    }
    if (!url.startsWith("https://chat.googleapis.com/v1/")) throw new Error(`unexpected fetch ${url}`);
    if ((init.headers as Record<string, string>)?.authorization !== "Bearer chat-app-token") return json(401, { error: "unauthenticated" });
    const u = new URL(url);
    let m = /^\/v1\/(spaces\/[^/]+)\/messages$/.exec(u.pathname);
    if (m && init.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      this.messages.push({ space: m[1]!, thread: (body.thread as { name?: string } | undefined)?.name ?? null, privateTo: (body.privateMessageViewer as { name?: string } | undefined)?.name ?? null, body });
      return json(200, { name: `${m[1]}/messages/${this.messages.length}` });
    }
    m = /^\/v1\/(spaces\/[^/]+)\/members$/.exec(u.pathname);
    if (m) {
      const r = this.spaces.get(m[1]!);
      if (!r) return json(404, { error: "not found" });
      return json(200, { memberships: r.map((n) => { const x = this.users.get(n)!; return { state: "JOINED", member: { name: x.name, type: x.type, domainId: x.domainId } }; }) });
    }
    return json(404, { error: "no route" });
  };
}
