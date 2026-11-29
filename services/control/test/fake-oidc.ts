// A local OIDC provider for SSO tests: discovery, JWKS and a token endpoint on a random port, built with jose.
// The test plays the browser: it reads the authorize URL the app redirects to and calls `approve` to mint a code.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";

export interface FakeOidc {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Mints a code for this authorize URL; `claims` go into the ID token (sub required). `idToken` overrides the token. */
  approve(authorizeUrl: string, claims: JWTPayload & { sub: string }, opts?: { nonce?: string; aud?: string; key?: "attacker"; idToken?: string }): string;
  tokenRequests: Array<{ auth: string | undefined; body: URLSearchParams }>;
  close(): Promise<void>;
}

export async function startFakeOidc(): Promise<FakeOidc> {
  const good = await generateKeyPair("RS256", { extractable: true });
  const attacker = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(good.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const clientId = "tavix-test-client";
  const clientSecret = randomBytes(16).toString("hex");
  const codes = new Map<string, { challenge: string; redirectUri: string; token: Promise<string> }>();
  const tokenRequests: FakeOidc["tokenRequests"] = [];
  let issuer = "";

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    const send = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/.well-known/openid-configuration") {
      return send(200, {
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ["RS256"], token_endpoint_auth_methods_supported: ["client_secret_basic"],
        code_challenge_methods_supported: ["S256"], response_types_supported: ["code"], subject_types_supported: ["public"],
      });
    }
    if (url.pathname === "/jwks") return send(200, { keys: [jwk] });
    if (url.pathname === "/token" && req.method === "POST") {
      let raw = "";
      for await (const c of req) raw += c;
      const body = new URLSearchParams(raw);
      tokenRequests.push({ auth: req.headers.authorization, body });
      const expected = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
      if (req.headers.authorization !== expected) return send(401, { error: "invalid_client" });
      const c = codes.get(body.get("code") ?? "");
      if (!c) return send(400, { error: "invalid_grant" });
      codes.delete(body.get("code")!);
      const verifier = body.get("code_verifier") ?? "";
      if (createHash("sha256").update(verifier).digest("base64url") !== c.challenge) return send(400, { error: "invalid_grant", error_description: "PKCE" });
      if (body.get("redirect_uri") !== c.redirectUri) return send(400, { error: "invalid_grant", error_description: "redirect_uri" });
      return send(200, { access_token: "at", token_type: "Bearer", expires_in: 3600, id_token: await c.token });
    }
    send(404, { error: "not_found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    issuer, clientId, clientSecret, tokenRequests,
    approve(authorizeUrl, claims, opts = {}) {
      const u = new URL(authorizeUrl);
      const code = randomBytes(12).toString("hex");
      const now = Math.floor(Date.now() / 1000);
      const token = opts.idToken ? Promise.resolve(opts.idToken) : new SignJWT({ ...claims, nonce: opts.nonce ?? u.searchParams.get("nonce") })
        .setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(issuer).setAudience(opts.aud ?? clientId)
        .setIssuedAt(now).setExpirationTime(now + 300).sign(opts.key === "attacker" ? attacker.privateKey : good.privateKey);
      codes.set(code, { challenge: u.searchParams.get("code_challenge")!, redirectUri: u.searchParams.get("redirect_uri")!, token });
      return code;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
