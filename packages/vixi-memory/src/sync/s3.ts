import * as NodeCrypto from "node:crypto";

import { assertObjectKey } from "./keys.ts";
import type { MemorySyncConfig, SyncObjectInfo, SyncTransport } from "./types.ts";

const sha256Hex = (data: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

const hmac = (key: string | Uint8Array, data: string) =>
  new Uint8Array(NodeCrypto.createHmac("sha256", key).update(data).digest());

/** RFC 3986 encoding as SigV4 wants it: everything but unreserved characters. */
const uriEncode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export const EMPTY_SHA256 = sha256Hex("");

/**
 * AWS Signature Version 4 for one request. `path` is the decoded object path; every header
 * passed is signed. Returns the headers to send (without `host`, which fetch derives).
 */
export const signV4 = (input: {
  readonly method: string;
  readonly host: string;
  readonly path: string;
  readonly query: ReadonlyArray<readonly [string, string]>;
  readonly headers: Readonly<Record<string, string>>;
  readonly payloadHash: string;
  readonly region: string;
  readonly service: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly date: Date;
}): Record<string, string> => {
  const amzDate = input.date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v])),
    "x-amz-content-sha256": input.payloadHash,
    "x-amz-date": amzDate,
  };
  const signed: Record<string, string> = { ...headers, host: input.host };
  const names = Object.keys(signed).sort();
  const canonicalHeaders = names
    .map((name) => `${name}:${signed[name]!.trim().replace(/\s+/g, " ")}\n`)
    .join("");
  const canonicalQuery = input.query
    .map(([key, value]) => [uriEncode(key), uriEncode(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const canonicalPath = input.path.split("/").map(uriEncode).join("/") || "/";
  const canonicalRequest = [
    input.method,
    canonicalPath,
    canonicalQuery,
    canonicalHeaders,
    names.join(";"),
    input.payloadHash,
  ].join("\n");
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = [day, input.region, input.service, "aws4_request"].reduce<string | Uint8Array>(
    (key, part) => hmac(key, part),
    `AWS4${input.secretAccessKey}`,
  );
  const signature = Buffer.from(hmac(signingKey, stringToSign)).toString("hex");
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
};

const xmlDecode = (value: string) =>
  value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

const xmlTag = (xml: string, tag: string) => {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? xmlDecode(match[1]!) : null;
};

/** S3-compatible object storage (AWS, Cloudflare R2, MinIO, B2), path-style URLs. */
export const createS3Transport = (
  config: Extract<MemorySyncConfig, { transport: "s3" }>,
): SyncTransport => {
  const endpoint = new URL(config.endpoint);
  const origin = endpoint.origin;
  const region = config.region ?? "auto";
  const prefix = config.prefix ? `${config.prefix.replace(/^\/+|\/+$/g, "")}/` : "";
  const request = async (
    method: "GET" | "PUT",
    objectKey: string | null,
    query: ReadonlyArray<readonly [string, string]> = [],
    body?: Uint8Array,
  ) => {
    const path = `/${config.bucket}${objectKey === null ? "" : `/${prefix}${objectKey}`}`;
    const headers = signV4({
      method,
      host: endpoint.host,
      path,
      query,
      headers: body ? { "content-type": "application/octet-stream" } : {},
      payloadHash: body ? sha256Hex(body) : EMPTY_SHA256,
      region,
      service: "s3",
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      date: new Date(),
    });
    const search = query.map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join("&");
    const url = `${origin}${path.split("/").map(uriEncode).join("/")}${search ? `?${search}` : ""}`;
    return fetch(url, body ? { method, headers, body: new Uint8Array(body) } : { method, headers });
  };
  return {
    kind: "s3",
    label: `${endpoint.host}/${config.bucket}${prefix ? `/${prefix.slice(0, -1)}` : ""}`,
    list: async (listPrefix) => {
      const out: Array<SyncObjectInfo> = [];
      let token: string | null = null;
      do {
        const query: Array<readonly [string, string]> = [
          ["list-type", "2"],
          ["prefix", `${prefix}${listPrefix}`],
        ];
        if (token) query.push(["continuation-token", token]);
        const response = await request("GET", null, query);
        if (!response.ok) throw new Error(`S3 list failed: HTTP ${response.status}`);
        const xml = await response.text();
        for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = xmlTag(match[1]!, "Key");
          if (key === null || !key.startsWith(prefix)) continue;
          const modified = xmlTag(match[1]!, "LastModified");
          out.push({
            key: key.slice(prefix.length),
            size: Number(xmlTag(match[1]!, "Size") ?? 0),
            modifiedAt: modified ? Date.parse(modified) : null,
          });
        }
        token = xmlTag(xml, "IsTruncated") === "true" ? xmlTag(xml, "NextContinuationToken") : null;
      } while (token);
      return out;
    },
    get: async (key) => {
      assertObjectKey(key);
      const response = await request("GET", key);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`S3 get ${key} failed: HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    },
    put: async (key, body) => {
      assertObjectKey(key);
      const response = await request("PUT", key, [], body);
      if (!response.ok) throw new Error(`S3 put ${key} failed: HTTP ${response.status}`);
    },
  };
};
