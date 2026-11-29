// The file list of a .zip without downloading it: the central directory sits at the end of the archive, so the preview
// fetches only the last bytes (a range request) and reads names and sizes from there. Pure: bytes in, entries out.
export interface ZipEntry { name: string; size: number; packed: number; dir: boolean }
export interface ZipList { entries: ZipEntry[]; total: number; truncated: boolean }

/** Bytes to fetch from the end: the end record (22 B + a comment up to 64 KiB) plus room for the directory. */
export const ZIP_TAIL = 256 * 1024;

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);

/** Parse the central directory out of the archive's tail. `null`: not a zip (or ZIP64 / a directory longer than the tail). */
export function listZip(tail: Uint8Array, max = 500): ZipList | null {
  const v = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= Math.max(0, tail.length - 22 - 65_535); i--) {
    if (u32(v, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = u16(v, eocd + 10), dirSize = u32(v, eocd + 12);
  if (count === 0xffff || dirSize === 0xffffffff) return null; // ZIP64
  let at = eocd - dirSize;
  if (at < 0) return null; // the directory starts before the bytes we have
  const dec = new TextDecoder("utf-8", { fatal: false });
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count && at + 46 <= eocd; n++) {
    if (u32(v, at) !== 0x02014b50) return entries.length ? { entries, total: count, truncated: true } : null;
    const nameLen = u16(v, at + 28), extra = u16(v, at + 30), comment = u16(v, at + 32);
    const name = dec.decode(tail.subarray(at + 46, at + 46 + nameLen));
    if (entries.length < max) entries.push({ name, size: u32(v, at + 24), packed: u32(v, at + 20), dir: name.endsWith("/") });
    at += 46 + nameLen + extra + comment;
  }
  return { entries, total: count, truncated: count > entries.length };
}
