// A 300 KB DOCX can inflate to 300 MiB; "20 MB" upload limits only count compressed bytes (TST-sw1-w-002). fflate's
// `filter` sees each entry's declared uncompressed size before anything is inflated, so refuse oversized packages there.
import type { UnzipFileInfo } from "fflate";

export const MAX_ENTRY_BYTES = 50 * 1024 * 1024;
export const MAX_UNZIPPED_BYTES = 100 * 1024 * 1024;

/** An `unzipSync` filter that keeps the entries `keep` selects and throws once their declared sizes exceed the limits. */
export function limitedFilter(keep: (f: UnzipFileInfo) => boolean = () => true, o: { maxEntry?: number; maxTotal?: number } = {}) {
  const maxEntry = o.maxEntry ?? MAX_ENTRY_BYTES, maxTotal = o.maxTotal ?? MAX_UNZIPPED_BYTES;
  let total = 0;
  return (f: UnzipFileInfo): boolean => {
    if (!keep(f)) return false;
    total += f.originalSize;
    if (f.originalSize > maxEntry || total > maxTotal) throw new Error("file too large once unpacked");
    return true;
  };
}
