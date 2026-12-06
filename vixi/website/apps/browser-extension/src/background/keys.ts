// Ed25519 device key, byte-compatible with @hermes/client (packages/client/src/keys.ts) and hermes-node
// (python/hermes_node/src/hermes_node/keys.py). The 32-byte seed is stored base64url (no padding).
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha512";
import type { KV } from "./store";

ed.etc.sha512Sync = (...m: Uint8Array[]) => sha512(ed.etc.concatBytes(...m));

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function b64url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]! << 16;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]!;
  }
  return out;
}

export function fromB64url(s: string): Uint8Array {
  const clean = s.trim().replace(/=+$/, "");
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch === "+" ? "-" : ch === "/" ? "_" : ch);
    if (v < 0) throw new Error("bad base64url");
    buf = ((buf << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

const utf8 = (s: string) => new TextEncoder().encode(s);

/** Same bytes as `refreshSigningString` in @hermes/protocol (kept local so the bundle does not pull in zod). */
export function refreshSigningString(deviceId: string, ts: number): string {
  return `refresh:${deviceId}:${ts}`;
}

export interface DeviceKey {
  publicKey: string; // base64url, 43 chars
  sign(message: string): string; // base64url signature
}

export function deviceKeyFromSeed(seed: Uint8Array): DeviceKey {
  if (seed.length !== 32) throw new Error("device key seed must be 32 bytes");
  const pub = ed.getPublicKey(seed);
  return { publicKey: b64url(pub), sign: (m) => b64url(ed.sign(utf8(m), seed)) };
}

export function verify(publicKey: string, message: string, signature: string): boolean {
  try {
    return ed.verify(fromB64url(signature), utf8(message), fromB64url(publicKey));
  } catch {
    return false;
  }
}

const KEY_NAME = "deviceKey";

export async function loadOrCreateDeviceKey(kv: KV, randomBytes: (n: number) => Uint8Array = defaultRandom): Promise<DeviceKey> {
  const existing = await kv.get<string>(KEY_NAME);
  if (existing) return deviceKeyFromSeed(fromB64url(existing));
  const seed = randomBytes(32);
  await kv.set(KEY_NAME, b64url(seed));
  return deviceKeyFromSeed(seed);
}

function defaultRandom(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

/** `exp` (seconds) of a JWT, or null. */
export function jwtExp(token: string): number | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const json = new TextDecoder().decode(fromB64url(part));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp : null;
  } catch {
    return null;
  }
}
