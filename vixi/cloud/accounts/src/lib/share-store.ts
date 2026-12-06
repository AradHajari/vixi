import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { encodeKeyPath, EMPTY_PAYLOAD_SHA256, payloadHash, signRequest, type S3Credentials } from "./s3-sign";

/**
 * Where share bytes live. Production: a Cloudflare R2 bucket (`R2_ENDPOINT`, `R2_SHARES_BUCKET`,
 * `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`). Local dev and tests: a directory (`VIXI_SHARES_DIR`).
 * With neither, sharing is off and the API answers 503 `shares_unavailable`.
 */
export interface ShareStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** The bytes, or null when the object is gone. */
  get(key: string): Promise<Uint8Array | null>;
  /** Idempotent. */
  delete(key: string): Promise<void>;
}

const KEY_RE = /^[a-z0-9][a-z0-9/_-]{0,200}$/;

function checkKey(key: string): string {
  if (!KEY_RE.test(key) || key.includes("..")) throw new Error(`invalid share object key: ${key}`);
  return key;
}

export class DirectoryShareStore implements ShareStore {
  constructor(private readonly root: string) {}

  private file(key: string): string {
    return path.join(this.root, ...checkKey(key).split("/"));
  }

  async put(key: string, body: Uint8Array, _contentType?: string): Promise<void> {
    const file = this.file(key);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, body, { mode: 0o600 });
    await rename(tmp, file);
  }

  async get(key: string): Promise<Uint8Array | null> {
    try {
      return await readFile(this.file(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.file(key), { force: true });
  }
}

export class S3ShareStore implements ShareStore {
  constructor(
    private readonly endpoint: string,
    private readonly bucket: string,
    private readonly creds: S3Credentials,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private url(key: string): URL {
    return new URL(`${this.endpoint.replace(/\/+$/, "")}/${encodeKeyPath(this.bucket)}/${encodeKeyPath(checkKey(key))}`);
  }

  private async send(method: string, key: string, body?: Uint8Array, contentType?: string): Promise<Response> {
    const url = this.url(key);
    const headers = signRequest(
      method,
      url,
      contentType ? { "content-type": contentType } : {},
      body ? payloadHash(body) : EMPTY_PAYLOAD_SHA256,
      this.creds,
    );
    return this.fetchImpl(url, { method, headers, body: body ? Buffer.from(body) : undefined, signal: AbortSignal.timeout(30_000) });
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    const res = await this.send("PUT", key, body, contentType);
    if (!res.ok) throw new Error(`object storage PUT failed: HTTP ${res.status}`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await this.send("GET", key);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`object storage GET failed: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await this.send("DELETE", key);
    if (!res.ok && res.status !== 404) throw new Error(`object storage DELETE failed: HTTP ${res.status}`);
  }
}

let override: ShareStore | null | undefined;

/** The configured store, or null when sharing is not set up on this deployment. */
export function getShareStore(): ShareStore | null {
  if (override !== undefined) return override;
  const env = process.env;
  const bucket = env.R2_SHARES_BUCKET?.trim();
  if (bucket) {
    const endpoint = env.R2_ENDPOINT?.trim();
    const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
    const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error("R2_SHARES_BUCKET needs R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY");
    }
    return new S3ShareStore(endpoint, bucket, { accessKeyId, secretAccessKey, region: "auto" });
  }
  const dir = env.VIXI_SHARES_DIR?.trim();
  return dir ? new DirectoryShareStore(dir) : null;
}

/** Test hook: a fixed store (null = not configured); undefined restores the environment's. */
export function setShareStoreForTests(store: ShareStore | null | undefined): void {
  override = store;
}
