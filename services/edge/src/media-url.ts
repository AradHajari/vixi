import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed media URLs (docs/MEDIA.md, "Playback"): a `<video>` / `<audio>` element cannot send the app's bearer, so the
 * app asks the edge (authenticated) for a short-lived URL `/m/<token>` bound to ONE instance path of the signed-in
 * user; the edge then serves that path with Range support and no other credentials. Like a pre-signed object-store URL:
 * the token names the user, the device (a signed-out device's URLs stop working), the path and an expiry.
 *
 * Token: base64url(JSON {u, d, p, e}) "." base64url(HMAC-SHA256(key, payload)), key = HMAC(EDGE_SHARED_SECRET,
 * "vixi-media-url-v1") so every edge replica verifies what another minted.
 */
export const MEDIA_URL_TTL_S = 6 * 3600;
/** Only these instance paths can be signed: a stored chat file's bytes, or a running download's stream. */
export const MEDIA_URL_PATH = /^\/hermes-cloud\/files\/(?:f_[a-z2-7]{20}|media\/m_[0-9a-f]{10}\/stream)$/;
export const MEDIA_TOKEN_RE = /^\/m\/([A-Za-z0-9_-]{16,600}\.[A-Za-z0-9_-]{43})$/;

export interface MediaClaims { u: string; d: string; p: string; e: number }

const b64u = (b: Buffer) => b.toString("base64url");

export function mediaKey(sharedSecret: string): Buffer {
  return createHmac("sha256", sharedSecret).update("vixi-media-url-v1").digest();
}

export function signMediaUrl(key: Buffer, claims: MediaClaims): string {
  const payload = b64u(Buffer.from(JSON.stringify(claims)));
  const mac = b64u(createHmac("sha256", key).update(payload).digest());
  return `${payload}.${mac}`;
}

/** The claims of a valid, unexpired token for an allowed path, or null. */
export function verifyMediaUrl(key: Buffer, token: string, nowS = Math.floor(Date.now() / 1000)): MediaClaims | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot), mac = token.slice(dot + 1);
  const want = createHmac("sha256", key).update(payload).digest();
  let got: Buffer;
  try { got = Buffer.from(mac, "base64url"); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let c: MediaClaims;
  try { c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as MediaClaims; } catch { return null; }
  if (!c || typeof c.u !== "string" || typeof c.d !== "string" || typeof c.p !== "string" || typeof c.e !== "number") return null;
  if (c.e < nowS || !MEDIA_URL_PATH.test(c.p)) return null;
  return c;
}
