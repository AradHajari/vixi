// HEIC/HEIF → raw RGBA with libheif compiled to wasm (libheif-js, pure JS + embedded wasm, no native deps).
// sharp's prebuilt libvips ships libheif with AVIF only (HEVC is patent-encumbered), so it cannot read iPhone photos.
// Orientation: libheif applies the HEIF transform properties (irot/imir/clap) while decoding, which is where iOS puts
// the camera orientation; the EXIF block inside the file is never read or copied, so the caller's JPEG has no EXIF.
// Memory: the image size is checked before any pixel is decoded (> MAX_HEIC_PIXELS is refused), and decodes run one
// at a time, so the wasm heap holds at most one image (RGBA ≤ 160 MB) plus the bitstream.
import { createRequire } from "node:module";

export const MAX_HEIC_PIXELS = 40_000_000;

interface HeifImage { get_width(): number; get_height(): number; is_primary(): boolean; free(): void;
  display(target: { data: Uint8ClampedArray; width: number; height: number }, cb: (r: { data: Uint8ClampedArray } | null) => void): void }
interface LibHeif { HeifDecoder: new () => { decoder: number | null; decode(b: Uint8Array): HeifImage[] }; heif_context_free(ctx: number): void }

let lib: LibHeif | null = null;
const load = (): LibHeif => (lib ??= createRequire(import.meta.url)("libheif-js/wasm-bundle") as LibHeif);

export class HeicError extends Error {}

let queue: Promise<unknown> = Promise.resolve();

/** Decodes the primary image to RGBA (transforms applied). Throws HeicError on unreadable or oversized input. */
export function decodeHeic(body: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const run = queue.then(() => decodeNow(body));
  queue = run.catch(() => undefined);
  return run;
}

async function decodeNow(body: Buffer) {
  const heif = load();
  const dec = new heif.HeifDecoder();
  const images = dec.decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  try {
    const img = images.find((i) => i.is_primary()) ?? images[0];
    if (!img) throw new HeicError("not a decodable HEIC/HEIF image");
    const width = img.get_width(), height = img.get_height();
    if (!(width > 0 && height > 0)) throw new HeicError("HEIC image has no size");
    if (width * height > MAX_HEIC_PIXELS) throw new HeicError(`HEIC image too large (${width}×${height}, max 40 MP)`);
    const out = await new Promise<Uint8ClampedArray>((resolve, reject) =>
      img.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (r) => (r ? resolve(r.data) : reject(new HeicError("HEIC decode failed")))));
    return { data: Buffer.from(out.buffer, out.byteOffset, out.byteLength), width, height };
  } finally {
    for (const i of images) i.free();
    if (dec.decoder) { heif.heif_context_free(dec.decoder); dec.decoder = null; }
  }
}
