// Raw-file storage behind a tiny interface (knowledge uploads, workflow files + evidence, mailbox attachments).
// Production uses ControlBlobAdapter over the shared control blob store (services/blobs.ts: fs locally, R2 via the
// S3 API in production). FsBlobStore / MemoryBlobStore stay for tests and the workflow worker fixture.
// Only extracted text is indexed; the raw file just needs to be retrievable.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type { BlobStore as ControlBlobStore } from "../blobs";

export interface BlobStore {
  putBlob(key: string, bytes: Uint8Array, mime: string): Promise<void>;
  getBlob(key: string): Promise<{ bytes: Uint8Array; mime: string } | null>;
  deleteBlob(key: string): Promise<void>;
}

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,400}$/;

export class FsBlobStore implements BlobStore {
  private root: string;
  constructor(root: string) { this.root = resolve(root); }
  private path(key: string) {
    if (!SAFE_KEY.test(key) || key.includes("..")) throw new Error("invalid blob key");
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error("invalid blob key");
    return p;
  }
  async putBlob(key: string, bytes: Uint8Array, mime: string) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, bytes);
    await writeFile(`${p}.mime`, mime);
  }
  async getBlob(key: string) {
    const p = this.path(key);
    try {
      const [bytes, mime] = await Promise.all([readFile(p), readFile(`${p}.mime`, "utf8").catch(() => "application/octet-stream")]);
      return { bytes: new Uint8Array(bytes), mime };
    } catch { return null; }
  }
  async deleteBlob(key: string) {
    const p = this.path(key);
    await rm(p, { force: true });
    await rm(`${p}.mime`, { force: true });
  }
}

export class MemoryBlobStore implements BlobStore {
  readonly blobs = new Map<string, { bytes: Uint8Array; mime: string }>();
  async putBlob(key: string, bytes: Uint8Array, mime: string) { this.blobs.set(key, { bytes, mime }); }
  async getBlob(key: string) { return this.blobs.get(key) ?? null; }
  async deleteBlob(key: string) { this.blobs.delete(key); }
}

/** Keys the control store accepts as-is (mirrors services/blobs.ts assertKey); anything else is hashed. */
const CONTROL_KEY = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,255}$/;
export function controlKey(key: string): string {
  if (!key) throw new Error("invalid blob key");
  if (CONTROL_KEY.test(key) && !key.includes("..") && !key.includes("//") && !key.endsWith("/")) return key;
  return `kx/${createHash("sha256").update(key).digest("hex")}`;
}

/** putBlob/getBlob/deleteBlob over the control blob store (same driver and bucket as /v1/blobs uploads). */
export class ControlBlobAdapter implements BlobStore {
  constructor(readonly store: ControlBlobStore) {}
  async putBlob(key: string, bytes: Uint8Array, mime: string) { await this.store.put(controlKey(key), Buffer.from(bytes), mime); }
  async getBlob(key: string) {
    const o = await this.store.get(controlKey(key));
    return o ? { bytes: new Uint8Array(o.body.buffer, o.body.byteOffset, o.body.byteLength), mime: o.mime } : null;
  }
  async deleteBlob(key: string) { await this.store.delete(controlKey(key)); }
}
