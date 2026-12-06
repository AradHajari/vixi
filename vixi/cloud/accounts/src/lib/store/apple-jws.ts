import { X509Certificate } from "node:crypto";
import { compactVerify, decodeProtectedHeader } from "jose";

/**
 * Verification of App Store signed data (StoreKit 2 transactions, renewal info and App Store Server
 * Notifications V2). Each is a compact JWS (ES256) whose `x5c` header carries leaf → intermediate →
 * root. The chain must verify link by link, end at Apple Root CA - G3 (pinned by fingerprint), carry
 * Apple's marker OIDs, and be valid at the time Apple signed the payload; then the leaf key must
 * verify the JWS. This is the same check Apple's App Store Server Library performs offline.
 */

/** SHA-256 of https://www.apple.com/certificateauthority/AppleRootCA-G3.cer (checked 2026-12-06). */
export const APPLE_ROOT_CA_G3_SHA256 =
  "63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79";

/** Apple's marker extensions: the App Store receipt-signing leaf and the WWDR intermediate. */
const LEAF_OID = "1.2.840.113635.100.6.11.1";
const INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1";

export class StoreVerificationError extends Error {}

let trustedRoots: readonly string[] = [APPLE_ROOT_CA_G3_SHA256];

/** Tests trust their own throwaway root (tests/fixtures/apple-test-pki); undefined restores Apple's. */
export function setAppleRootsForTests(fingerprints: readonly string[] | undefined): void {
  trustedRoots = fingerprints ?? [APPLE_ROOT_CA_G3_SHA256];
}

/** DER encoding of an OBJECT IDENTIFIER (tag, length, content). */
function oidDer(oid: string): Buffer {
  const parts = oid.split(".").map(Number);
  const [a = 0, b = 0, ...rest] = parts;
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return Buffer.from([0x06, bytes.length, ...bytes]);
}

function hasExtension(cert: X509Certificate, oid: string): boolean {
  return cert.raw.includes(oidDer(oid));
}

function normaliseFingerprint(fp: string): string {
  return fp.replaceAll(":", "").toUpperCase();
}

function parseChain(jws: string): [X509Certificate, X509Certificate, X509Certificate] {
  let header;
  try {
    header = decodeProtectedHeader(jws);
  } catch {
    throw new StoreVerificationError("not a JWS");
  }
  if (header.alg !== "ES256") throw new StoreVerificationError("unexpected JWS algorithm");
  const x5c = header.x5c;
  if (!Array.isArray(x5c) || x5c.length !== 3) throw new StoreVerificationError("JWS must carry a three-certificate x5c chain");
  try {
    const [leaf, intermediate, root] = x5c.map((b64) => new X509Certificate(Buffer.from(b64, "base64")));
    if (!leaf || !intermediate || !root) throw new Error("missing certificate");
    return [leaf, intermediate, root];
  } catch {
    throw new StoreVerificationError("x5c holds an unreadable certificate");
  }
}

function verifyChain(leaf: X509Certificate, intermediate: X509Certificate, root: X509Certificate): void {
  const pinned = trustedRoots.map(normaliseFingerprint);
  if (!pinned.includes(normaliseFingerprint(root.fingerprint256))) throw new StoreVerificationError("chain does not end at Apple's root");
  if (!root.verify(root.publicKey)) throw new StoreVerificationError("root is not self-signed");
  if (!intermediate.ca || !intermediate.checkIssued(root) || !intermediate.verify(root.publicKey)) {
    throw new StoreVerificationError("intermediate is not issued by the root");
  }
  if (leaf.ca || !leaf.checkIssued(intermediate) || !leaf.verify(intermediate.publicKey)) {
    throw new StoreVerificationError("leaf is not issued by the intermediate");
  }
  if (!hasExtension(intermediate, INTERMEDIATE_OID)) throw new StoreVerificationError("intermediate lacks Apple's marker");
  if (!hasExtension(leaf, LEAF_OID)) throw new StoreVerificationError("leaf lacks Apple's marker");
}

function checkValidity(certs: X509Certificate[], at: Date): void {
  for (const cert of certs) {
    if (at < cert.validFromDate || at > cert.validToDate) throw new StoreVerificationError("certificate not valid at signing time");
  }
}

/**
 * Verify an App Store JWS and return its payload. Certificates must be valid at the payload's
 * `signedDate` (as Apple's library does offline), or now when the payload has none.
 */
export async function verifyAppleJws<T extends object>(jws: string, now: Date = new Date()): Promise<T> {
  if (typeof jws !== "string" || jws.split(".").length !== 3) throw new StoreVerificationError("not a JWS");
  const [leaf, intermediate, root] = parseChain(jws);
  verifyChain(leaf, intermediate, root);
  let payload: unknown;
  try {
    const verified = await compactVerify(jws, leaf.publicKey, { algorithms: ["ES256"] });
    payload = JSON.parse(new TextDecoder().decode(verified.payload));
  } catch {
    throw new StoreVerificationError("JWS signature does not verify");
  }
  if (!payload || typeof payload !== "object") throw new StoreVerificationError("JWS payload is not an object");
  const signedDate = (payload as { signedDate?: unknown }).signedDate;
  checkValidity([leaf, intermediate, root], typeof signedDate === "number" ? new Date(signedDate) : now);
  return payload as T;
}
