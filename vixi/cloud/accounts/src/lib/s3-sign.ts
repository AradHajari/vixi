import { createHash, createHmac } from "node:crypto";

/**
 * AWS Signature Version 4 for S3-compatible object storage (Cloudflare R2): enough for one object
 * PUT, GET or DELETE with a signed payload hash. No SDK: three verbs do not need one.
 */

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

const sha256Hex = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

export const EMPTY_PAYLOAD_SHA256 = sha256Hex("");

/** RFC 3986 encoding as S3 wants it: every byte but unreserved ones; `/` kept in paths. */
function encode(value: string, keepSlash: boolean): string {
  return Array.from(new TextEncoder().encode(value), (b) => {
    const c = String.fromCharCode(b);
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === "/")) return c;
    return `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }).join("");
}

export function encodeKeyPath(path: string): string {
  return encode(path, true);
}

/**
 * The headers to send for one request: `authorization`, `x-amz-date` and `x-amz-content-sha256`
 * added to `headers` (`host` is signed from the URL). `now` is injectable for test vectors.
 */
export function signRequest(
  method: string,
  url: URL,
  headers: Record<string, string>,
  payloadSha256: string,
  creds: S3Credentials,
  now: Date = new Date(),
): Record<string, string> {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const all: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) all[k.toLowerCase()] = v.trim().replace(/\s+/g, " ");
  all.host = url.host;
  all["x-amz-date"] = amzDate;
  all["x-amz-content-sha256"] = payloadSha256;
  const names = Object.keys(all).sort();
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => `${encode(k, false)}=${encode(v, false)}`)
    .sort()
    .join("&");
  const canonical = [
    method,
    url.pathname || "/",
    query,
    names.map((n) => `${n}:${all[n]}\n`).join(""),
    names.join(";"),
    payloadSha256,
  ].join("\n");
  const scope = `${day}/${creds.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonical)].join("\n");
  const kDate = hmac(`AWS4${creds.secretAccessKey}`, day);
  const kSigning = hmac(hmac(hmac(kDate, creds.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");
  const out = { ...headers, "x-amz-date": amzDate, "x-amz-content-sha256": payloadSha256 };
  return {
    ...out,
    authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

export function payloadHash(body: Uint8Array): string {
  return sha256Hex(body);
}
