// Bearer-token verification for chat platforms (E3.7), with an injectable fetch and clock:
// - Microsoft Bot Connector: OpenID metadata from login.botframework.com → JWKS; issuer https://api.botframework.com,
//   audience = the bot's app id, RS256, the signing key must be endorsed for the activity's channel ("msteams"), and the
//   token's `serviceurl` claim must equal the activity's serviceUrl.
// - Google Chat: issuer chat@system.gserviceaccount.com, audience = the GCP project number, keys from the service
//   account's JWKS.
// Keys are cached (24 h); an unknown kid refetches at most once a minute (rotation without letting a flood of bogus
// kids hammer the provider).
import { decodeProtectedHeader, importJWK, type JWK, jwtVerify, type JWTPayload } from "jose";

export const BOTFRAMEWORK_OPENID = "https://login.botframework.com/v1/.well-known/openidconfiguration";
export const BOTFRAMEWORK_ISSUER = "https://api.botframework.com";
export const GCHAT_ISSUER = "chat@system.gserviceaccount.com";
export const GCHAT_JWKS = "https://www.googleapis.com/service_accounts/v1/jwk/chat@system.gserviceaccount.com";
const CACHE_MS = 24 * 3600_000;
const REFETCH_MS = 60_000;
const CLOCK_TOLERANCE_S = 300;

export class TokenError extends Error {
  constructor(readonly reason: string) { super(`token rejected: ${reason}`); }
}

type EndorsedJwk = JWK & { kid?: string; endorsements?: string[] };

/** A JWKS fetched from `jwksUrl` (or discovered from an OpenID metadata document). */
export class KeySet {
  private keys: EndorsedJwk[] = [];
  private fetchedAt = 0;
  private inflight: Promise<void> | null = null;
  constructor(private o: { fetch: typeof fetch; now: () => number; jwksUrl?: string; openIdUrl?: string }) {}

  private async load() {
    let url = this.o.jwksUrl;
    if (this.o.openIdUrl) {
      const meta = await this.o.fetch(this.o.openIdUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!meta.ok) throw new TokenError(`openid_metadata_${meta.status}`);
      url = ((await meta.json()) as { jwks_uri?: string }).jwks_uri;
      if (!url || !/^https:\/\//.test(url)) throw new TokenError("openid_metadata_invalid");
    }
    const res = await this.o.fetch(url!, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new TokenError(`jwks_${res.status}`);
    const body = (await res.json()) as { keys?: EndorsedJwk[] };
    this.keys = Array.isArray(body.keys) ? body.keys : [];
    this.fetchedAt = this.o.now();
  }
  private refresh() {
    this.inflight ??= this.load().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  async key(kid: string | undefined): Promise<EndorsedJwk> {
    const age = this.o.now() - this.fetchedAt;
    if (!this.fetchedAt || age > CACHE_MS) await this.refresh();
    let k = this.keys.find((x) => x.kid === kid);
    if (!k && age > REFETCH_MS) { await this.refresh(); k = this.keys.find((x) => x.kid === kid); }
    if (!k) throw new TokenError("unknown_key");
    return k;
  }
}

const bearer = (h: string | undefined) => (h && /^Bearer [A-Za-z0-9._~+/=-]+$/.test(h) ? h.slice(7) : null);

async function verifyWith(keys: KeySet, token: string, o: { issuer: string; audience: string; now: number; check?: (k: EndorsedJwk, p: JWTPayload) => void }) {
  let kid: string | undefined;
  try {
    const h = decodeProtectedHeader(token);
    if (h.alg !== "RS256") throw new TokenError("bad_alg");
    kid = h.kid;
  } catch (err) { if (err instanceof TokenError) throw err; throw new TokenError("malformed"); }
  const jwk = await keys.key(kid);
  const key = await importJWK({ ...jwk, alg: "RS256" }, "RS256").catch(() => { throw new TokenError("bad_key"); });
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, key, { issuer: o.issuer, audience: o.audience, algorithms: ["RS256"], clockTolerance: CLOCK_TOLERANCE_S, currentDate: new Date(o.now) }));
  } catch (err) {
    const code = (err as { code?: string }).code ?? "";
    throw new TokenError(code === "ERR_JWT_EXPIRED" ? "expired" : code === "ERR_JWT_CLAIM_VALIDATION_FAILED" ? `claim_${(err as { claim?: string }).claim ?? "invalid"}` : "bad_signature");
  }
  o.check?.(jwk, payload);
  return payload;
}

/** Bot Framework (Teams) tokens. */
export class BotFrameworkAuth {
  private keys: KeySet;
  constructor(private o: { appId: string; fetch: typeof fetch; now: () => number }) {
    this.keys = new KeySet({ fetch: o.fetch, now: o.now, openIdUrl: BOTFRAMEWORK_OPENID });
  }
  async verify(authorization: string | undefined, activity: { serviceUrl?: string; channelId?: string }): Promise<JWTPayload> {
    const token = bearer(authorization);
    if (!token) throw new TokenError("missing");
    return verifyWith(this.keys, token, {
      issuer: BOTFRAMEWORK_ISSUER, audience: this.o.appId, now: this.o.now(),
      check: (k, p) => {
        if (!activity.channelId || !(k.endorsements ?? []).includes(activity.channelId)) throw new TokenError("not_endorsed");
        const su = (p as { serviceurl?: string; serviceUrl?: string }).serviceurl ?? (p as { serviceUrl?: string }).serviceUrl;
        if (!su || !activity.serviceUrl || su.replace(/\/$/, "") !== activity.serviceUrl.replace(/\/$/, "")) throw new TokenError("service_url_mismatch");
      },
    });
  }
}

/** Google Chat app tokens (audience = project number). */
export class GoogleChatAuth {
  private keys: KeySet;
  constructor(private o: { projectNumber: string; fetch: typeof fetch; now: () => number }) {
    this.keys = new KeySet({ fetch: o.fetch, now: o.now, jwksUrl: GCHAT_JWKS });
  }
  async verify(authorization: string | undefined): Promise<JWTPayload> {
    const token = bearer(authorization);
    if (!token) throw new TokenError("missing");
    return verifyWith(this.keys, token, { issuer: GCHAT_ISSUER, audience: this.o.projectNumber, now: this.o.now() });
  }
}
