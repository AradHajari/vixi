// Key-based blob store shared by every control feature: put/get/delete/signedUrl over a driver.
// Drivers: fs (BLOB_DIR, the dev default) and S3-compatible (Cloudflare R2, BLOB_DRIVER=s3) with a minimal SigV4
// signer, so no AWS SDK dependency. Signed URLs point at control (`GET /v1/blobs/<key>?exp&sig`, HMAC-SHA256) and are
// valid BLOB_SIGNED_TTL_SEC. Owned uploads (`blobs` rows) and read access live in services/blob-rows.ts; enterprise
// raw files (knowledge, workflows, mail) reach this store through services/knowledge/blobs.ts ControlBlobAdapter.
// Runbook: docs/runbooks/blobs.md.
import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { Env } from "../env";
import { safeEqual } from "../lib/crypto";
import { invalid } from "../lib/errors";

export type BlobBody = Buffer | Uint8Array | Readable | ReadableStream<Uint8Array>;
export interface BlobObject { body: Buffer; mime: string; bytes: number }

export interface BlobDriver {
  readonly name: "fs" | "s3" | "memory";
  put(key: string, body: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<BlobObject | null>;
  delete(key: string): Promise<void>;
}

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,255}$/;
export function assertKey(key: string): string {
  if (!KEY_RE.test(key) || key.includes("..") || key.includes("//") || key.endsWith("/")) throw invalid("Invalid blob key");
  return key;
}

export async function toBuffer(body: BlobBody): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  const stream = body instanceof Readable ? body : Readable.fromWeb(body as never);
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
  return Buffer.concat(parts);
}

// ── fs ─────────────────────────────────────────────────────────────────────────
export class FsBlobDriver implements BlobDriver {
  readonly name = "fs" as const;
  private root: string;
  constructor(dir: string) { this.root = resolve(dir); }
  private path(key: string) {
    const p = resolve(join(this.root, assertKey(key)));
    if (!p.startsWith(this.root + "/")) throw invalid("Invalid blob key");
    return p;
  }
  async put(key: string, body: Buffer, mime: string) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
    await writeFile(`${p}.mime`, mime);
  }
  async get(key: string): Promise<BlobObject | null> {
    const p = this.path(key);
    try {
      const body = await readFile(p);
      const mime = await readFile(`${p}.mime`, "utf8").catch(() => "application/octet-stream");
      return { body, mime, bytes: body.length };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }
  async delete(key: string) {
    const p = this.path(key);
    await rm(p, { force: true });
    await rm(`${p}.mime`, { force: true });
  }
}

/** In-memory driver for tests. */
export class MemoryBlobDriver implements BlobDriver {
  readonly name = "memory" as const;
  objects = new Map<string, BlobObject>();
  async put(key: string, body: Buffer, mime: string) { this.objects.set(assertKey(key), { body, mime, bytes: body.length }); }
  async get(key: string) { return this.objects.get(key) ?? null; }
  async delete(key: string) { this.objects.delete(key); }
}

// ── S3 / R2 (SigV4) ────────────────────────────────────────────────────────────
const sha256hex = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const hmacRaw = (k: Buffer | string, s: string) => createHmac("sha256", k).update(s).digest();
/** RFC 3986 encoding as SigV4 wants it (keeps `/` in paths when asked). */
export const uriEncode = (s: string, keepSlash = false) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(keepSlash ? /%2F/g : /$^/, "/");

export interface SigV4Input {
  method: string; url: string; headers: Record<string, string>; payloadHash: string;
  accessKey: string; secret: string; region: string; service?: string; amzDate: string;
}
/** Returns the Authorization header value for a request (AWS Signature Version 4, header-based). */
export function sigv4Authorization(i: SigV4Input): string {
  const u = new URL(i.url);
  const service = i.service ?? "s3";
  const date = i.amzDate.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...i.headers, host: u.host })) headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, " ");
  const names = Object.keys(headers).sort();
  const canonicalQuery = [...u.searchParams.entries()].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort(([a, x], [b, y]) => (a === b ? (x! < y! ? -1 : 1) : a! < b! ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [
    i.method.toUpperCase(), uriEncode(decodeURIComponent(u.pathname), true), canonicalQuery,
    names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), i.payloadHash,
  ].join("\n");
  const scope = `${date}/${i.region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", i.amzDate, scope, sha256hex(canonical)].join("\n");
  const kDate = hmacRaw(`AWS4${i.secret}`, date);
  const kSigning = hmacRaw(hmacRaw(hmacRaw(kDate, i.region), service), "aws4_request");
  const sig = createHmac("sha256", kSigning).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${i.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${sig}`;
}

export interface S3Config { endpoint: string; bucket: string; accessKey: string; secret: string; region: string }
export class S3BlobDriver implements BlobDriver {
  readonly name = "s3" as const;
  constructor(private c: S3Config, private fetchImpl: typeof fetch = (...a) => fetch(...a), private now: () => number = Date.now) {}
  private url(key: string) { return `${this.c.endpoint.replace(/\/$/, "")}/${uriEncode(this.c.bucket)}/${uriEncode(assertKey(key), true)}`; }
  private async send(method: string, key: string, body?: Buffer, extra: Record<string, string> = {}) {
    const url = this.url(key);
    const amzDate = new Date(this.now()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const payloadHash = sha256hex(body ?? "");
    const headers: Record<string, string> = { ...extra, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
    headers.authorization = sigv4Authorization({ method, url, headers, payloadHash, accessKey: this.c.accessKey, secret: this.c.secret, region: this.c.region, amzDate });
    return this.fetchImpl(url, { method, headers, body: body ? new Uint8Array(body) : undefined });
  }
  async put(key: string, body: Buffer, mime: string) {
    // No explicit content-length: fetch sets it from the body, and once undici 8 is loaded (drivers/docker.ts) it
    // becomes Node's global dispatcher, which refuses a hand-set content-length ("fetch failed", invalid header).
    const res = await this.send("PUT", key, body, { "content-type": mime });
    if (!res.ok) throw new Error(`blob put failed: ${res.status}`);
  }
  async get(key: string): Promise<BlobObject | null> {
    const res = await this.send("GET", key);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`blob get failed: ${res.status}`);
    const body = Buffer.from(await res.arrayBuffer());
    return { body, mime: res.headers.get("content-type") ?? "application/octet-stream", bytes: body.length };
  }
  async delete(key: string) {
    const res = await this.send("DELETE", key);
    if (!res.ok && res.status !== 404) throw new Error(`blob delete failed: ${res.status}`);
  }
}

// ── store ──────────────────────────────────────────────────────────────────────
export interface BlobStoreOptions { signingSecret: string; ttlSec: number; baseUrl: string; now?: () => number }

export class BlobStore {
  constructor(readonly driver: BlobDriver, private o: BlobStoreOptions) {}
  async put(key: string, body: BlobBody, mime: string): Promise<{ key: string; bytes: number; sha256: string }> {
    const buf = await toBuffer(body);
    await this.driver.put(assertKey(key), buf, mime);
    return { key, bytes: buf.length, sha256: sha256hex(buf) };
  }
  get(key: string) { return this.driver.get(assertKey(key)); }
  delete(key: string) { return this.driver.delete(assertKey(key)); }

  private sign(key: string, exp: number) { return createHmac("sha256", this.o.signingSecret).update(`${key}\n${exp}`).digest("base64url"); }
  /** `<api>/v1/blobs/<key>?exp=<unix s>&sig=<hmac>`; anyone holding it can read the blob until exp. */
  signedUrl(key: string, ttlSec?: number): string {
    const exp = Math.floor((this.o.now?.() ?? Date.now()) / 1000) + (ttlSec ?? this.o.ttlSec);
    return `${this.o.baseUrl.replace(/\/$/, "")}/v1/blobs/${uriEncode(assertKey(key), true)}?exp=${exp}&sig=${this.sign(key, exp)}`;
  }
  verify(key: string, exp: string | undefined, sig: string | undefined, nowMs: number): boolean {
    if (!exp || !sig || !/^\d{1,12}$/.test(exp)) return false;
    if (Number(exp) * 1000 < nowMs) return false;
    return safeEqual(sig, this.sign(key, Number(exp)));
  }
}

export function makeBlobStore(env: Env, now: () => number, driver?: BlobDriver): BlobStore {
  const useS3 = env.BLOB_DRIVER === "s3" || (!env.BLOB_DRIVER && !!env.BLOB_S3_ENDPOINT);
  let d = driver;
  if (!d && useS3) {
    if (!env.BLOB_S3_ENDPOINT || !env.BLOB_S3_BUCKET || !env.BLOB_S3_ACCESS_KEY || !env.BLOB_S3_SECRET) {
      throw new Error("BLOB_DRIVER=s3 needs BLOB_S3_ENDPOINT, BLOB_S3_BUCKET, BLOB_S3_ACCESS_KEY and BLOB_S3_SECRET");
    }
    d = new S3BlobDriver({ endpoint: env.BLOB_S3_ENDPOINT, bucket: env.BLOB_S3_BUCKET, accessKey: env.BLOB_S3_ACCESS_KEY, secret: env.BLOB_S3_SECRET, region: env.BLOB_S3_REGION });
  }
  d ??= new FsBlobDriver(env.BLOB_DIR);
  const signingSecret = env.BLOB_SIGNING_SECRET ?? createHmac("sha256", env.JWT_SECRET).update("hermes-blob-sign").digest("hex");
  return new BlobStore(d, { signingSecret, ttlSec: env.BLOB_SIGNED_TTL_SEC, baseUrl: env.HERMES_API_URL, now });
}
