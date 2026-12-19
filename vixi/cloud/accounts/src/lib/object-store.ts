import { S3ShareStore, type ShareStore } from "./share-store";

/**
 * Private object storage for diagnostics bundles: a bucket on the deployment's R2 account
 * (`R2_DIAGNOSTICS_BUCKET`, with `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`; any
 * S3-compatible store, local S3 in dev). The client is the share links' (src/lib/share-store.ts).
 * Off (uploads answer 503) while the bucket is unset.
 */

export type ObjectStore = ShareStore;

let override: ObjectStore | null | undefined;

/** Test hook: an in-memory store (or null for "not configured"); undefined restores the environment's. */
export function setObjectStoreForTests(store: ObjectStore | null | undefined): void {
  override = store;
}

/** The diagnostics bucket, or null when it is not configured. */
export function diagnosticsStore(): ObjectStore | null {
  if (override !== undefined) return override;
  const e = process.env;
  const bucket = e.R2_DIAGNOSTICS_BUCKET?.trim();
  if (!bucket) return null;
  const endpoint = e.R2_ENDPOINT?.trim();
  const accessKeyId = e.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = e.R2_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error("R2_DIAGNOSTICS_BUCKET needs R2_ENDPOINT, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY");
  }
  return new S3ShareStore(endpoint, bucket, { accessKeyId, secretAccessKey, region: "auto" });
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
