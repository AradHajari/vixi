// Ed25519 device keys (HANDOFF B5). Pure JS so it runs in browsers, React Native and Node.
import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha512";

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
  const clean = s.replace(/=+$/, "");
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = B64.indexOf(ch === "+" ? "-" : ch === "/" ? "_" : ch);
    if (v < 0) throw new Error("bad base64url");
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

const utf8 = (s: string) => new TextEncoder().encode(s);

/** Where the 32-byte private key seed lives: Keychain/Keystore on mobile, IndexedDB/localStorage on web. */
export interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface DeviceKey {
  publicKey: string; // base64url
  sign(message: string): string; // base64url signature
}

export function deviceKeyFromSeed(seed: Uint8Array): DeviceKey {
  const pub = ed.getPublicKey(seed);
  return { publicKey: b64url(pub), sign: (m) => b64url(ed.sign(utf8(m), seed)) };
}

/** Store key of this device's private key seed. */
export const DEVICE_KEY = "hermes.deviceKey";

export async function loadOrCreateDeviceKey(store: SecretStore, randomBytes: (n: number) => Uint8Array): Promise<DeviceKey> {
  const existing = await store.get(DEVICE_KEY);
  if (existing) return deviceKeyFromSeed(fromB64url(existing));
  const seed = randomBytes(32);
  await store.set(DEVICE_KEY, b64url(seed));
  return deviceKeyFromSeed(seed);
}

export function verify(publicKey: string, message: string, signature: string): boolean {
  try {
    return ed.verify(fromB64url(signature), utf8(message), fromB64url(publicKey));
  } catch {
    return false;
  }
}
