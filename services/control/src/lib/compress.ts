// Brotli & gzip compression for public JSON responses (session lists, settings, connections...): nothing in front of
// control compresses them (Traefik passes them through), and phones on slow links pay for every KB.
// Only finished JSON strings in [MIN_BYTES, MAX_BYTES], never streams, never /internal (same-host callers), never twice.
import { promisify } from "node:util";
import { brotliCompress as brotliCb, gzip as gzipCb, constants } from "node:zlib";
import type { FastifyReply } from "fastify";

const gzip = promisify(gzipCb);
const brotliCompress = promisify(brotliCb);

export const MIN_BYTES = 1024;
/** Skip one-shot in-memory compression on huge responses to avoid libuv threadpool saturation & double-buffering spikes. */
export const MAX_BYTES = 8 * 1024 * 1024;

export type JsonEncoding = "br" | "gzip";

/** Parses Accept-Encoding honoring q=0 exclusions; prefers Brotli over gzip. */
export function pickJsonEncoding(acceptEncoding: string | string[] | undefined): JsonEncoding | null {
  const ae = (Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding ?? "").toLowerCase();
  if (!ae) return null;
  const allowed = (name: string) =>
    ae.split(",").some((part) => {
      const [enc, ...params] = part.trim().split(";");
      return enc?.trim() === name && !params.some((x) => /^\s*q=0(\.0*)?\s*$/.test(x));
    });
  if (allowed("br")) return "br";
  if (allowed("gzip")) return "gzip";
  return null;
}

export async function compressJson(
  url: string,
  acceptEncoding: string | string[] | undefined,
  reply: FastifyReply,
  payload: unknown,
): Promise<unknown> {
  if (typeof payload !== "string" || url.startsWith("/internal/")) return payload;
  if (reply.getHeader("content-encoding")) return payload;
  const ct = String(reply.getHeader("content-type") ?? "");
  if (!ct.includes("json")) return payload;
  // Fast-path UTF-8 byte length check: a string of < MIN_BYTES / 4 UTF-16 code units can never reach MIN_BYTES bytes.
  if (payload.length < MIN_BYTES / 4) return payload;
  const byteLen = Buffer.byteLength(payload, "utf8");
  if (byteLen < MIN_BYTES || byteLen > MAX_BYTES) return payload;
  const enc = pickJsonEncoding(acceptEncoding);
  if (!enc) return payload;

  const buf = Buffer.from(payload, "utf8");
  const out = enc === "br"
    ? await brotliCompress(buf, {
        params: {
          [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
          [constants.BROTLI_PARAM_QUALITY]: 4,
          [constants.BROTLI_PARAM_SIZE_HINT]: byteLen,
        },
      })
    : await gzip(buf, { level: 5, strategy: constants.Z_DEFAULT_STRATEGY });

  reply.header("content-encoding", enc);
  const prevVary = reply.getHeader("vary");
  const varyStr = prevVary ? String(prevVary) : "";
  if (!/\baccept-encoding\b/i.test(varyStr)) {
    reply.header("vary", varyStr ? `${varyStr}, Accept-Encoding` : "Accept-Encoding");
  }
  reply.header("content-length", out.length);
  return out;
}
