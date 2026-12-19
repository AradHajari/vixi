import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import type { MemoryPaths } from "../core/paths.ts";

const MAGIC = new TextEncoder().encode("VXM1");
const NONCE_BYTES = 24;
const KEY_BYTES = 32;
const CODEC_ZSTD = 1;
const CODEC_BROTLI = 2;

export class SyncKeyError extends Error {}

const hasZstd = typeof NodeZlib.zstdCompressSync === "function";

/** Compressed plaintext is prefixed with a codec byte so a brotli-only runtime can still read. */
const compress = (plain: Uint8Array): Uint8Array => {
  const body = hasZstd ? NodeZlib.zstdCompressSync(plain) : NodeZlib.brotliCompressSync(plain);
  const out = new Uint8Array(body.length + 1);
  out[0] = hasZstd ? CODEC_ZSTD : CODEC_BROTLI;
  out.set(body, 1);
  return out;
};

const decompress = (packed: Uint8Array): Uint8Array => {
  const body = packed.subarray(1);
  if (packed[0] === CODEC_ZSTD) {
    if (!hasZstd) throw new Error("This Node runtime cannot read zstd segments");
    return new Uint8Array(NodeZlib.zstdDecompressSync(body));
  }
  if (packed[0] === CODEC_BROTLI) return new Uint8Array(NodeZlib.brotliDecompressSync(body));
  throw new Error(`Unknown codec ${packed[0]}`);
};

/** `VXM1 | nonce | XChaCha20-Poly1305(codec | compressed)`, authenticated against the object key. */
export const seal = (key: Uint8Array, objectKey: string, plain: Uint8Array): Uint8Array => {
  const nonce = new Uint8Array(NodeCrypto.randomBytes(NONCE_BYTES));
  const aad = new TextEncoder().encode(objectKey);
  const cipher = xchacha20poly1305(key, nonce, aad).encrypt(compress(plain));
  const out = new Uint8Array(MAGIC.length + NONCE_BYTES + cipher.length);
  out.set(MAGIC, 0);
  out.set(nonce, MAGIC.length);
  out.set(cipher, MAGIC.length + NONCE_BYTES);
  return out;
};

/** Throws on a wrong key, a renamed object, or any modified byte. */
export const open = (key: Uint8Array, objectKey: string, sealed: Uint8Array): Uint8Array => {
  if (sealed.length < MAGIC.length + NONCE_BYTES + 16) throw new Error("Object is truncated");
  for (let index = 0; index < MAGIC.length; index += 1) {
    if (sealed[index] !== MAGIC[index]) throw new Error("Not a memory sync object");
  }
  const nonce = sealed.subarray(MAGIC.length, MAGIC.length + NONCE_BYTES);
  const aad = new TextEncoder().encode(objectKey);
  let packed: Uint8Array;
  try {
    packed = xchacha20poly1305(key, nonce, aad).decrypt(
      sealed.subarray(MAGIC.length + NONCE_BYTES),
    );
  } catch {
    throw new SyncKeyError("Sealed with a different memory key, or modified");
  }
  return decompress(packed);
};

export const keyId = (key: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 16);

const checksum = (key: Uint8Array) =>
  NodeCrypto.createHash("sha256").update("vxm1:").update(key).digest("hex").slice(0, 8);

const readKeyFile = (path: string): Uint8Array | null => {
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.statSync(path);
  } catch {
    return null;
  }
  if ((stat.mode & 0o077) !== 0) {
    console.warn(`[memory sync] ${path} was readable by others; restricting it to 0600`);
    NodeFS.chmodSync(path, 0o600);
  }
  const key = new Uint8Array(NodeFS.readFileSync(path));
  if (key.length !== KEY_BYTES) throw new SyncKeyError(`${path} is not a ${KEY_BYTES}-byte key`);
  return key;
};

const writeKeyFile = (path: string, key: Uint8Array, exclusive: boolean) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(temp, key, { mode: 0o600, flag: "wx" });
  try {
    if (exclusive) NodeFS.linkSync(temp, path);
    else NodeFS.renameSync(temp, path);
  } finally {
    NodeFS.rmSync(temp, { force: true });
  }
};

export const readKey = (paths: MemoryPaths): Uint8Array | null => readKeyFile(paths.vaultKey);

export const ensureKey = (paths: MemoryPaths): Uint8Array => {
  const existing = readKeyFile(paths.vaultKey);
  if (existing) return existing;
  try {
    writeKeyFile(paths.vaultKey, new Uint8Array(NodeCrypto.randomBytes(KEY_BYTES)), true);
  } catch (error) {
    // Another process created it first; theirs wins.
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return readKeyFile(paths.vaultKey)!;
};

/** `vxm1-<base64url key>-<checksum>`: paste it into `joinKey` on the other device. */
export const exportKey = (paths: MemoryPaths): string => {
  const key = ensureKey(paths);
  return `vxm1-${Buffer.from(key).toString("base64url")}-${checksum(key)}`;
};

export const parseExportedKey = (exported: string): Uint8Array => {
  const match = /^vxm1-([A-Za-z0-9_-]{43})-([0-9a-f]{8})$/.exec(exported.replace(/\s+/g, ""));
  if (!match) throw new SyncKeyError("That is not a memory sync key (expected vxm1-…)");
  const key = new Uint8Array(Buffer.from(match[1]!, "base64url"));
  if (key.length !== KEY_BYTES || checksum(key) !== match[2]) {
    throw new SyncKeyError("The sync key checksum does not match; check for a copy/paste error");
  }
  return key;
};

export const joinKey = (
  paths: MemoryPaths,
  exported: string,
  options: { readonly force?: boolean } = {},
): void => {
  const key = parseExportedKey(exported);
  const existing = readKeyFile(paths.vaultKey);
  if (existing && Buffer.compare(existing, key) === 0) return;
  if (existing && !options.force) {
    throw new SyncKeyError(
      "This device already has a different sync key; join with { force: true } to replace it",
    );
  }
  writeKeyFile(paths.vaultKey, key, false);
};
