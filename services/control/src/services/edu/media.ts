// Edu layer on the shared blob store (services/blob-rows.ts, enterprise 0021_blobs): image normalization (EXIF rotate
// + strip, HEIC → JPEG, ≤ 3000 px) as the POST /v1/blobs + /internal/blobs upload handler, and extra read access
// (class teacher/TA, the submitting student, personal-batch owner) as a registered blob reader. registerEduBlobs()
// installs both; the routes themselves are enterprise's routes/blobs.ts.
// HEIC/HEIF (iPhone default) is decoded by libheif-wasm (./heic.ts; sharp's libheif is AVIF-only) and re-encoded as
// JPEG, so it can be graded and shown in every browser. Undecodable or > 40 MP HEIC is refused (400), never stored.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import type { Ctx } from "../../context";
import { type BlobReader, type BlobRow, insertBlobRow, registerBlobReader, setBlobUploadHandler, sniffMime } from "../blob-rows";
import { invalid } from "../../lib/errors";
import { decodeHeic } from "./heic";

// Keep libvips lean on the 1 GB control container: no operation cache, two worker threads.
sharp.cache(false);
sharp.concurrency(2);

export const MAX_IMAGE_PX = 3000;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf", "text/plain": "txt" };

export { getBlobRow, sniffMime, type BlobRow } from "../blob-rows";

export interface Normalized { body: Buffer; mime: string; w: number | null; h: number | null }

export async function normalizeImage(body: Buffer, mime: string): Promise<Normalized> {
  try {
    // HEIC arrives as raw RGBA with orientation already applied and no metadata; everything else is EXIF-rotated.
    const src = mime === "image/heic" ? await decodeHeic(body).then((r) => sharp(r.data, { raw: { width: r.width, height: r.height, channels: 4 } }).flatten({ background: "#fff" }))
      : sharp(body, { failOn: "error" }).rotate();
    const img = src.resize({ width: MAX_IMAGE_PX, height: MAX_IMAGE_PX, fit: "inside", withoutEnlargement: true });
    const out = mime === "image/png" ? img.png() : mime === "image/webp" ? img.webp({ quality: 85 }) : img.jpeg({ quality: 85, mozjpeg: true });
    const { data, info } = await out.toBuffer({ resolveWithObject: true }); // no withMetadata(): EXIF/GPS dropped
    return { body: data, mime: mime === "image/png" || mime === "image/webp" ? mime : "image/jpeg", w: info.width, h: info.height };
  } catch (err) {
    throw invalid(`Unreadable image (${(err as Error).message.slice(0, 80)})`);
  }
}

/** Stores bytes for `ownerId`. Images are normalized; PDFs are kept; anything else is refused unless `allow` has it. */
export async function putEduBlob(ctx: Ctx, ownerId: string, raw: Buffer, o: { allow?: string[] } = {}): Promise<BlobRow> {
  const sniffed = sniffMime(raw);
  const allow = o.allow ?? ["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"];
  if (!sniffed || !allow.includes(sniffed)) throw invalid("Unsupported file type");
  const n = sniffed.startsWith("image/") ? await normalizeImage(raw, sniffed) : { body: raw, mime: sniffed, w: null, h: null };
  return insertBlobRow(ctx, { key: `edu/${randomUUID()}.${EXT[n.mime] ?? "bin"}`, ownerId, mime: n.mime, body: n.body, width: n.w, height: n.h });
}

/** Stores an already-rendered image (PDF page) without re-encoding. */
export async function putRenderedPage(ctx: Ctx, ownerId: string, body: Buffer, w: number, h: number): Promise<BlobRow> {
  return insertBlobRow(ctx, { key: `edu/${randomUUID()}.jpg`, ownerId, mime: "image/jpeg", body, width: w, height: h });
}

/**
 * Blob reader (registerBlobReader): a teacher/TA of a class whose submission pages use the blob; the student of that
 * submission; the owner of a personal batch (no class); class members for class materials. The owner is checked by
 * blob-rows canReadBlob before readers run.
 */
export const eduCanReadBlob: BlobReader = async (ctx, userId, row) => {
  const hit = await ctx.db.execute(sql`
    select 1 from submissions s
    join assignments a on a.id = s.assignment_id
    left join class_members m on m.class_id = a.class_id and m.user_id = ${userId} and m.status = 'active' and m.role in ('teacher','ta')
    where s.pages @> ${JSON.stringify([{ blob: row.key }])}::jsonb
      and (s.student_id = ${userId} or m.user_id is not null or (a.class_id is null and a.created_by = ${userId}))
    limit 1`);
  if (hit.length) return true;
  const mat = await ctx.db.execute(sql`
    select 1 from class_materials cm join class_members m on m.class_id = cm.class_id and m.user_id = ${userId} and m.status = 'active'
    where cm.ref = ${row.key} and (cm.published or m.role in ('teacher','ta')) limit 1`);
  return mat.length > 0;
};

/** Edu upload handler behind POST /v1/blobs and /internal/blobs: normalized images (HEIC accepted), PDFs as-is. */
export const eduUploadHandler = (ctx: Ctx, ownerId: string, raw: Buffer) => putEduBlob(ctx, ownerId, raw);

let registered = false;
/** Installs the edu reader + upload handler on the shared blob routes (idempotent; module-level hooks). */
export function registerEduBlobs(): void {
  if (registered) return;
  registered = true;
  registerBlobReader(eduCanReadBlob);
  setBlobUploadHandler(eduUploadHandler);
}

export const blobUrl = (ctx: Ctx, key: string) => ctx.blobs.signedUrl(key);
