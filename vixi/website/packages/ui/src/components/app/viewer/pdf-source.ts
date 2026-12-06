// How a PDF reaches PDF.js: the first 256 KiB in one range request (usually enough for page 1 of a linearized or small
// file) and then only the byte ranges PDF.js asks for, fetched with the app's own authenticated client (so token
// refresh, the retry rules and every platform's fetch behave as for every other file call). Servers or proxies that ignore
// Range still work: the 200 body is the whole file and is handed over as data.
// Pure of React and of PDF.js: `fetchRange` is injected, so the rules are unit-tested (pdf-source.test.ts).

export const FIRST_CHUNK = 256 * 1024;
/** Smaller range requests are widened to this: PDF.js asks for 64 KiB pieces and a 170 ms round trip each would dominate. */
export const MIN_RANGE = 256 * 1024;
/** Files up to this size are simply downloaded whole in the first request. */
export const WHOLE_BELOW = FIRST_CHUNK;

export interface RangeResponse { status: number; contentRange: string | null; bytes: Uint8Array }
/** `end` is exclusive; `null` begin = the whole file. */
export type FetchRange = (begin: number | null, end: number | null, signal: AbortSignal) => Promise<RangeResponse>;

export type PdfSource =
  | { kind: "whole"; length: number; data: Uint8Array }
  | { kind: "ranged"; length: number; initial: Uint8Array; read: (begin: number, end: number, signal: AbortSignal) => Promise<Uint8Array> };

/** Total size from `Content-Range: bytes 0-262143/9182226`; null when absent (cross-origin hides it) or `*`. */
export function totalFromContentRange(h: string | null): number | null {
  const m = /\/(\d+)\s*$/.exec(h ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Opens `fetchRange` as a PdfSource. `knownSize`: the byte size when the caller has it (a stored PDF's size, or an Office
 * file's `previewSize`); used when the response headers do not reveal the total (CORS hides Content-Range cross-origin).
 */
export async function openPdfSource(fetchRange: FetchRange, signal: AbortSignal, knownSize?: number): Promise<PdfSource> {
  const first = await fetchRange(0, FIRST_CHUNK, signal);
  if (first.status === 200) return { kind: "whole", length: first.bytes.length, data: first.bytes };
  const total = totalFromContentRange(first.contentRange) ?? knownSize ?? null;
  if (total == null) {
    // Cannot range without a length: take the file whole (one more request, never an unbounded retry).
    const all = await fetchRange(null, null, signal);
    return { kind: "whole", length: all.bytes.length, data: all.bytes };
  }
  if (total <= first.bytes.length || total <= WHOLE_BELOW) return { kind: "whole", length: total, data: first.bytes };
  return {
    kind: "ranged", length: total, initial: first.bytes,
    async read(begin, end, sig) {
      const to = Math.min(total, Math.max(end, begin + MIN_RANGE));
      const r = await fetchRange(begin, to, sig);
      // A server that answers a range with the whole body: slice what was asked for.
      return r.status === 200 ? r.bytes.subarray(begin, to) : r.bytes;
    },
  };
}
