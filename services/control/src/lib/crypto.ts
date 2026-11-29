import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const hmac = (key: string, s: string) => createHmac("sha256", key).update(s).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 6-digit numeric code. */
export const numericCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function pairCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += PAIR_ALPHABET[randomInt(0, PAIR_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** AES-256-GCM. Output: base64(iv[12] | tag[16] | ciphertext). */
export function seal(key: Buffer, plaintext: Buffer, aad?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  if (aad) c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function open(key: Buffer, sealed: string, aad?: string): Buffer {
  const buf = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  if (aad) d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

/** PKCE S256 pair. */
export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}
