import { AwsClient } from "aws4fetch";

/**
 * Private object storage for diagnostics bundles: any S3-compatible bucket (Cloudflare R2 in
 * production, MinIO in local dev), addressed path-style (`<endpoint>/<bucket>/<key>`). Off unless
 * all of DIAGNOSTICS_S3_ENDPOINT, _BUCKET, _ACCESS_KEY_ID and _SECRET_ACCESS_KEY are set.
 */

export interface ObjectStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
}

export class S3ObjectStore implements ObjectStore {
  private readonly client: AwsClient;

  constructor(
    private readonly endpoint: string,
    private readonly bucket: string,
    accessKeyId: string,
    secretAccessKey: string,
    region = "auto",
  ) {
    this.client = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region });
  }

  private url(key: string): string {
    const path = key.split("/").map(encodeURIComponent).join("/");
    return `${this.endpoint.replace(/\/+$/, "")}/${encodeURIComponent(this.bucket)}/${path}`;
  }

  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    const res = await this.client.fetch(this.url(key), {
      method: "PUT",
      body: body as Uint8Array<ArrayBuffer>,
      headers: { "content-type": contentType },
      signal: AbortSignal.timeout(60_000),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`object store PUT answered ${res.status}`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await this.client.fetch(this.url(key), { signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`object store GET answered ${res.status}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await this.client.fetch(this.url(key), { method: "DELETE", signal: AbortSignal.timeout(30_000) });
    await res.body?.cancel();
    // S3 answers 204 whether or not the key existed.
    if (!res.ok && res.status !== 404) throw new Error(`object store DELETE answered ${res.status}`);
  }
}

let override: ObjectStore | null | undefined;

/** Test hook: an in-memory store (or null for "not configured"). */
export function setObjectStoreForTests(store: ObjectStore | null | undefined): void {
  override = store;
}

/** The diagnostics bucket, or null when it is not configured. */
export function diagnosticsStore(): ObjectStore | null {
  if (override !== undefined) return override;
  const e = process.env;
  const endpoint = e.DIAGNOSTICS_S3_ENDPOINT?.trim();
  const bucket = e.DIAGNOSTICS_S3_BUCKET?.trim();
  const id = e.DIAGNOSTICS_S3_ACCESS_KEY_ID?.trim();
  const secret = e.DIAGNOSTICS_S3_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !id || !secret) return null;
  return new S3ObjectStore(endpoint, bucket, id, secret, e.DIAGNOSTICS_S3_REGION?.trim() || "auto");
}

/** In-memory store for tests. */
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();
  async put(key: string, body: Uint8Array, contentType: string): Promise<void> {
    this.objects.set(key, { body, contentType });
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.objects.get(key)?.body ?? null;
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}
