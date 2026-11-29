// Compression for /u/* passthrough answers (sf2-perf, 2026-11-27). Nothing compressed them: the instance (aiohttp) sends
// raw JSON, Traefik passes it through, and a long chat's history page is megabytes of mostly tool output (measured 2.5 MB
// for 200 tool calls; brotli brings it to a tenth). Only finished text bodies: never an event stream (it must flush per
// event), never a range or an already encoded body, never one with an ETag (the instance's 304s compare it), never tiny.
import zlib from "node:zlib";

const MIN_BYTES = 1024;
const TEXTY = /^(application\/(json|[a-z.+-]*\+json|javascript|xml)|text\/(?!event-stream))/i;

export type Encoding = "br" | "gzip";

/** The encoding to use for this answer, or null to pass it through unchanged. `rh`: the instance's headers, lower-cased. */
export function pickEncoding(acceptEncoding: string | string[] | undefined, method: string, status: number, rh: Record<string, string>): Encoding | null {
  if (method === "HEAD" || status === 204 || status === 304 || status === 206 || status < 200) return null;
  if (rh["content-encoding"] || rh["content-range"] || rh["etag"]) return null;
  if (!TEXTY.test(rh["content-type"] ?? "")) return null;
  const len = rh["content-length"] === undefined ? NaN : Number(rh["content-length"]);
  if (Number.isFinite(len) && len < MIN_BYTES) return null;
  const ae = (Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding ?? "").toLowerCase();
  const allowed = (name: string) => ae.split(",").some((p) => { const [n, ...params] = p.trim().split(";"); return n.trim() === name && !params.some((x) => /^\s*q=0(\.0*)?\s*$/.test(x)); });
  if (allowed("br")) return "br";
  if (allowed("gzip")) return "gzip";
  return null;
}

/** A streaming compressor tuned for speed (brotli 4 / gzip 5: within a few % of the best ratio on JSON, at ~100 MB/s). */
export function compressor(enc: Encoding, sizeHint?: number): zlib.BrotliCompress | zlib.Gzip {
  if (enc === "br") {
    return zlib.createBrotliCompress({ params: {
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      ...(sizeHint && Number.isFinite(sizeHint) ? { [zlib.constants.BROTLI_PARAM_SIZE_HINT]: sizeHint } : {}),
    } });
  }
  return zlib.createGzip({ level: 5 });
}

/** The instance's headers rewritten for a compressed body (length unknown up front; caches keyed on the encoding). */
export function compressedHeaders(out: Record<string, string>, enc: Encoding): void {
  delete out["content-length"];
  out["content-encoding"] = enc;
  out["vary"] = out["vary"] ? `${out["vary"]}, Accept-Encoding` : "Accept-Encoding";
}
