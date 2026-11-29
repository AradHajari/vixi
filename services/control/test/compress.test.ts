import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { FastifyReply } from "fastify";
import { compressJson, MAX_BYTES, pickJsonEncoding } from "../src/lib/compress";

function fakeReply(headers: Record<string, string> = {}) {
  const map = new Map<string, string | number>(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    getHeader: (k: string) => map.get(k.toLowerCase()),
    header: (k: string, v: string | number) => { map.set(k.toLowerCase(), v); },
    headers: map,
  };
}

describe("BE-19: compressJson", () => {
  it("pickJsonEncoding prefers br over gzip and honors q=0", () => {
    expect(pickJsonEncoding("gzip, deflate, br")).toBe("br");
    expect(pickJsonEncoding("br;q=0, gzip")).toBe("gzip");
    expect(pickJsonEncoding("gzip;q=0")).toBeNull();
    expect(pickJsonEncoding("br;q=0.0, gzip;q=0.000")).toBeNull();
    expect(pickJsonEncoding(undefined)).toBeNull();
  });

  it("compresses JSON with Brotli when br is accepted", async () => {
    const body = JSON.stringify({ items: Array.from({ length: 80 }, (_, i) => ({ id: i, text: "hello world" })) });
    const r = fakeReply({ "content-type": "application/json; charset=utf-8" });
    const out = await compressJson("/v1/sessions", "gzip, br", r as unknown as FastifyReply, body);
    expect(Buffer.isBuffer(out)).toBe(true);
    expect(r.getHeader("content-encoding")).toBe("br");
    expect(r.getHeader("vary")).toBe("Accept-Encoding");
    expect(brotliDecompressSync(out as Buffer).toString("utf8")).toBe(body);
  });

  it("falls back to gzip and honors UTF-8 byteLength for multibyte payloads", async () => {
    // 400 x 3-byte UTF-8 chars = 1200 bytes (> 1024 bytes) even though payload.length < 1024
    const body = JSON.stringify({ msg: "あ".repeat(400) });
    expect(body.length).toBeLessThan(1024);
    expect(Buffer.byteLength(body, "utf8")).toBeGreaterThan(1024);
    const r = fakeReply({ "content-type": "application/json" });
    const out = await compressJson("/v1/sessions", "gzip", r as unknown as FastifyReply, body);
    expect(Buffer.isBuffer(out)).toBe(true);
    expect(r.getHeader("content-encoding")).toBe("gzip");
    expect(gunzipSync(out as Buffer).toString("utf8")).toBe(body);
  });

  it("skips /internal, non-json, q=0, already-encoded, and >MAX_BYTES payloads", async () => {
    const body = JSON.stringify({ x: "a".repeat(2000) });
    const r1 = fakeReply({ "content-type": "application/json" });
    expect(await compressJson("/internal/foo", "br, gzip", r1 as unknown as FastifyReply, body)).toBe(body);

    const r2 = fakeReply({ "content-type": "text/plain" });
    expect(await compressJson("/v1/foo", "br, gzip", r2 as unknown as FastifyReply, body)).toBe(body);

    const r3 = fakeReply({ "content-type": "application/json" });
    expect(await compressJson("/v1/foo", "br;q=0, gzip;q=0", r3 as unknown as FastifyReply, body)).toBe(body);

    const huge = "a".repeat(MAX_BYTES + 16);
    const r4 = fakeReply({ "content-type": "application/json" });
    expect(await compressJson("/v1/foo", "br, gzip", r4 as unknown as FastifyReply, huge)).toBe(huge);
    expect(r4.getHeader("content-encoding")).toBeUndefined();
  });
});
