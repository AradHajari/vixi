import { createPublicKey, type KeyObject } from "node:crypto";
import { calculateJwkThumbprint, decodeProtectedHeader, exportJWK, jwtVerify, type JWTPayload } from "jose";

/**
 * `scope` is the token's `scp` claim: set ("node" | "browser") on a paired computer's or browser extension's token, which
 * may use the device channel and only the `/u/*` calls in DEVICE_SCOPE_PATHS (server.ts). Null = a full app session,
 * including every token minted before the claim existed.
 */
export interface Principal { userId: string; deviceId: string; exp: number | null; scope?: string | null }

/** Ed25519 public key from base64 SPKI DER (one line, what the specs hold) or PEM. */
export function parsePublicKey(v: string): KeyObject {
  const k = v.includes("-----BEGIN") ? createPublicKey(v) : createPublicKey({ key: Buffer.from(v.trim(), "base64"), format: "der", type: "spki" });
  if (k.asymmetricKeyType !== "ed25519") throw new Error("JWT_PUBLIC_KEYS: expected Ed25519 keys");
  return k;
}
/** `kid` = RFC 7638 thumbprint of the public key (control computes the same from its private key). */
export const keyId = async (pub: KeyObject) => calculateJwkThumbprint(await exportJWK(pub));

export interface VerifierKeys {
  /** Control's EdDSA public keys (JWT_PUBLIC_KEYS). The edge cannot mint tokens with these. */
  publicKeys: string[];
}

/**
 * Verifies an access token (claims `{sub, did, typ:"access"[, scp]}`): EdDSA only, matched by `kid` against control's
 * public keys. Returns null when invalid or signed with any other algorithm.
 */
export function makeVerifier(keys: VerifierKeys) {
  // Parsed eagerly so a bad key fails at startup, not on the first request.
  const parsed = (keys.publicKeys ?? []).filter(Boolean).map(parsePublicKey);
  if (!parsed.length) throw new Error("JWT_PUBLIC_KEYS: at least one Ed25519 public key is required");
  const pubs = Promise.all(parsed.map(async (pub) => ({ kid: await keyId(pub), pub })));
  /** `why.expired` is set when the token is genuine (signature checked) but past its expiry: a normal refresh, not a guess. */
  return async function verifyAccess(token: string | null | undefined, why?: { expired?: boolean }): Promise<Principal | null> {
    if (!token) return null;
    try {
      const h = decodeProtectedHeader(token);
      if (h.alg !== "EdDSA") return null;
      const pub = (await pubs).find((p) => p.kid === h.kid)?.pub;
      if (!pub) return null;
      const { payload }: { payload: JWTPayload } = await jwtVerify(token, pub, { algorithms: ["EdDSA"], requiredClaims: ["exp"] });
      if (payload.typ !== "access") return null;
      if (typeof payload.sub !== "string" || !payload.sub) return null;
      if (typeof payload.did !== "string" || !payload.did) return null;
      return { userId: payload.sub, deviceId: payload.did, exp: typeof payload.exp === "number" ? payload.exp : null, scope: typeof payload.scp === "string" && payload.scp ? payload.scp : null };
    } catch (e) {
      // jose checks the signature before the claims, so ERR_JWT_EXPIRED means control issued this token.
      if (why && (e as { code?: string }).code === "ERR_JWT_EXPIRED") why.expired = true;
      return null;
    }
  };
}
export type Verifier = ReturnType<typeof makeVerifier>;

export function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1]!.trim() : null;
}

/**
 * Token from `Sec-WebSocket-Protocol`. Accepted forms: `bearer, <token>` (preferred; the edge
 * echoes `bearer`) or a single `bearer.<token>` entry.
 */
export function protocolToken(header: string | undefined): { token: string; select: string } | null {
  if (!header) return null;
  const parts = header.split(",").map((s) => s.trim()).filter(Boolean);
  const i = parts.findIndex((p) => p.toLowerCase() === "bearer");
  if (i >= 0 && parts[i + 1]) return { token: parts[i + 1]!, select: parts[i]! };
  const dotted = parts.find((p) => p.toLowerCase().startsWith("bearer."));
  if (dotted) return { token: dotted.slice(7), select: dotted };
  return null;
}
