// Owned uploads on the shared blob store: `blobs` rows (0021), content sniffing and read access.
// Read access is the owner, plus whatever a feature registers with registerBlobReader (education registers class
// teachers/TAs and the submitting student). A feature can also take over uploads (setBlobUploadHandler), e.g. to
// normalize images; the default stores the sniffed bytes as-is.
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Ctx } from "../context";
import { blobs } from "../db/schema";
import { invalid } from "../lib/errors";

export type BlobRow = typeof blobs.$inferSelect;

/** Content sniffing; the client's Content-Type is never trusted. */
export function sniffMime(b: Buffer): string | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (b.subarray(4, 8).toString("latin1") === "ftyp" && /^(heic|heix|hevc|hevx|mif1|msf1|heim|heis)$/.test(b.subarray(8, 12).toString("latin1"))) return "image/heic";
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

/** Types the default upload accepts (HEIC needs a decoder, so only a feature's upload handler can take it). */
export const DEFAULT_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf", "text/plain": "txt" };

export async function insertBlobRow(ctx: Ctx, r: { key: string; ownerId: string; mime: string; body: Buffer; width?: number | null; height?: number | null }): Promise<BlobRow> {
  const put = await ctx.blobs.put(r.key, r.body, r.mime);
  const [row] = await ctx.db.insert(blobs).values({
    key: r.key, ownerId: r.ownerId, mime: r.mime, bytes: put.bytes, sha256: put.sha256, width: r.width ?? null, height: r.height ?? null, createdAt: new Date(ctx.clock.now()),
  }).returning();
  return row!;
}

/** Default upload: sniffed type from DEFAULT_UPLOAD_TYPES, stored unchanged under `u/<uuid>.<ext>`. */
export async function putUserBlob(ctx: Ctx, ownerId: string, raw: Buffer): Promise<BlobRow> {
  const mime = sniffMime(raw);
  if (!mime || !DEFAULT_UPLOAD_TYPES.includes(mime)) throw invalid("Unsupported file type");
  return insertBlobRow(ctx, { key: `u/${randomUUID()}.${EXT[mime] ?? "bin"}`, ownerId, mime, body: raw });
}

export type BlobUploadHandler = (ctx: Ctx, ownerId: string, raw: Buffer) => Promise<BlobRow>;
let uploadHandler: BlobUploadHandler = putUserBlob;
/** Replaces the handler behind POST /v1/blobs and POST /internal/blobs; returns a restore function. */
export function setBlobUploadHandler(h: BlobUploadHandler): () => void {
  const prev = uploadHandler;
  uploadHandler = h;
  return () => { uploadHandler = prev; };
}
export const uploadBlob: BlobUploadHandler = (ctx, ownerId, raw) => uploadHandler(ctx, ownerId, raw);

export async function getBlobRow(ctx: Ctx, key: string): Promise<BlobRow | null> {
  const [row] = await ctx.db.select().from(blobs).where(and(eq(blobs.key, key), isNull(blobs.deletedAt)));
  return row ?? null;
}

/** Extra read grants beyond the owner. Resolvers must not throw for keys they don't know (return false). */
export type BlobReader = (ctx: Ctx, userId: string, row: BlobRow) => Promise<boolean> | boolean;
const readers = new Set<BlobReader>();
/** Registers a read resolver (e.g. education: class teachers of a submission); returns an unregister function. */
export function registerBlobReader(r: BlobReader): () => void {
  readers.add(r);
  return () => { readers.delete(r); };
}

export async function canReadBlob(ctx: Ctx, userId: string, row: BlobRow): Promise<boolean> {
  if (row.ownerId === userId) return true;
  for (const r of readers) if (await r(ctx, userId, row)) return true;
  return false;
}
