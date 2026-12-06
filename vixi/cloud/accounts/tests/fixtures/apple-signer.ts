import { readFileSync } from "node:fs";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { CompactSign } from "jose";

/**
 * TEST-ONLY: signs payloads the way the App Store does (ES256 JWS with an x5c chain), using the
 * throwaway PKI in tests/fixtures/apple-test-pki (see generate.sh). Tests trust it with
 * setAppleRootsForTests([TEST_ROOT_FINGERPRINT]).
 */

const dir = new URL("./apple-test-pki/", import.meta.url);
const pem = (name: string) => readFileSync(new URL(name, dir), "utf8");
const der = (name: string) => new X509Certificate(pem(name)).raw.toString("base64");

export const TEST_ROOT_FINGERPRINT = new X509Certificate(pem("root.crt")).fingerprint256;

export const TEST_CHAIN = {
  leaf: der("leaf.crt"),
  leafNoOid: der("leaf-no-oid.crt"),
  intermediate: der("intermediate.crt"),
  root: der("root.crt"),
};

export async function signApple(
  payload: object,
  opts: { x5c?: string[]; key?: "leaf" | "leaf-no-oid"; alg?: "ES256" } = {},
): Promise<string> {
  const key = createPrivateKey(pem(opts.key === "leaf-no-oid" ? "leaf-no-oid.key" : "leaf.key"));
  const x5c = opts.x5c ?? [TEST_CHAIN.leaf, TEST_CHAIN.intermediate, TEST_CHAIN.root];
  return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: opts.alg ?? "ES256", x5c })
    .sign(key);
}
