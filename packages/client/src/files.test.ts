import { describe, expect, it } from "vitest";
import {
  FILE_ID_RE, HermesClient, UPLOAD_SINGLE_SHOT, contentMismatch, deviceKeyFromSeed, fileKindOf, nextChunkSize, sniffContent, formatBytes, hermesFileId, hermesFileIds, mediaPaths, memoryStore, parseAttachments,
} from "./index";

const ID1 = "f_abcdefghijklmnopqrst";
const ID2 = "f_234567abcdefghijklmn";
const MiB = 1024 * 1024;
const KiB = 1024;

type Handler = (req: { method: string; url: URL; body: Uint8Array | null; headers: Record<string, string> }) => Response | Promise<Response>;

async function bytesOf(body: unknown): Promise<Uint8Array | null> {
  if (body == null) return null;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (typeof body === "string") return new TextEncoder().encode(body);
  throw new Error("unexpected body " + typeof body);
}

function client(handler: Handler) {
  const calls: Array<{ method: string; path: string; size: number; bodyType: string }> = [];
  const fake = (async (url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    const u = new URL(url);
    const body = await bytesOf(init?.body);
    calls.push({ method: init?.method ?? "GET", path: u.pathname + u.search, size: body?.byteLength ?? 0, bodyType: init?.body?.constructor?.name ?? "none" });
    return handler({ method: init?.method ?? "GET", url: u, body, headers: (init?.headers ?? {}) as Record<string, string> });
  }) as unknown as typeof fetch;
  const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
  return { c, calls };
}
const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const info = (name: string, size: number) => ({ id: ID1, name, mime: "application/octet-stream", size, kind: "other", direction: "in", path: `/opt/data/files/${ID1}/${name}`, createdAt: "2026-01-01T00:00:00Z", hasThumb: false });

/** In-memory chunked-upload server; `fail` lets a test inject failures per PUT number. */
function chunkServer(opts: { fail?: (n: number, offset: number) => Response | "network" | null; chunkSize?: number } = {}) {
  let received = 0;
  let puts = 0;
  let deleted = false;
  let stored = new Uint8Array(0);
  const handler: Handler = ({ method, url, body }) => {
    const p = url.pathname;
    if (method === "POST" && p === "/u/hermes-cloud/files/uploads") return j({ uploadId: "up1", chunkSize: opts.chunkSize ?? 8 * MiB, maxSize: 512 * MiB });
    if (method === "PUT" && p === "/u/hermes-cloud/files/uploads/up1") {
      const n = puts++;
      const offset = Number(url.searchParams.get("offset"));
      const f = opts.fail?.(n, offset);
      if (f === "network") throw new TypeError("Failed to fetch");
      if (f) return f;
      if (offset !== received) return j({ error: { code: "offset_mismatch", message: "bad offset" }, received }, 409);
      const next = new Uint8Array(received + body!.byteLength);
      next.set(stored); next.set(body!, received);
      stored = next; received = next.byteLength;
      return j({ received });
    }
    if (method === "POST" && p === "/u/hermes-cloud/files/uploads/up1/complete") return j(info("big.bin", received));
    if (method === "DELETE" && p === "/u/hermes-cloud/files/uploads/up1") { deleted = true; return j({ ok: true }); }
    return j({ error: { code: "not_found", message: p } }, 404);
  };
  return { handler, get stored() { return stored; }, get deleted() { return deleted; }, get puts() { return puts; } };
}
function pattern(n: number) {
  const u = new Uint8Array(n);
  for (let i = 0; i < n; i++) u[i] = (i * 31 + 7) & 255;
  return u;
}
/** Byte equality without vitest's (very slow on 16 MiB) deep diff. */
function same(a: Uint8Array, b: Uint8Array) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe("uploadFile", () => {
  it("single-shot ≤ 1 MiB: POST with name/mime/session in the query and octet-stream bytes", async () => {
    let seen: { url?: URL; body?: Uint8Array | null; ct?: string } = {};
    const { c, calls } = client(({ url, body, headers }) => { seen = { url, body, ct: headers["content-type"] }; return j(info("a b.txt", 5)); });
    const progress: Array<[number, number]> = [];
    const r = await c.uploadFile({ name: "a b.txt", size: 5, mime: "text/plain", data: new TextEncoder().encode("hello") }, { sessionId: "s1", onProgress: (a, b) => progress.push([a, b]) });
    expect(r.id).toBe(ID1);
    expect(calls).toHaveLength(1);
    expect(seen.url!.pathname).toBe("/u/hermes-cloud/files");
    expect(Object.fromEntries(seen.url!.searchParams)).toEqual({ name: "a b.txt", mime: "text/plain", sessionId: "s1" });
    expect(new TextDecoder().decode(seen.body!)).toBe("hello");
    expect(seen.ct).toBe("application/octet-stream");
    expect(calls[0]!.bodyType).toBe("ArrayBuffer"); // RN fetch: Uint8Array goes as an ArrayBuffer slice
    expect(progress).toEqual([[0, 5], [5, 5]]);
  });

  it("sends exactly the Uint8Array view (not its whole backing buffer)", async () => {
    let body: Uint8Array | null = null;
    const { c } = client((r) => { body = r.body; return j(info("x", 3)); });
    const backing = new Uint8Array([9, 9, 1, 2, 3, 9]);
    await c.uploadFile({ name: "x", size: 3, data: backing.subarray(2, 5) });
    expect([...body!]).toEqual([1, 2, 3]);
  });

  it("exactly 1 MiB is one request; 1 MiB + 1 byte is chunked", async () => {
    const one = client(() => j(info("a.bin", UPLOAD_SINGLE_SHOT)));
    await one.c.uploadFile({ name: "a.bin", size: UPLOAD_SINGLE_SHOT, data: pattern(UPLOAD_SINGLE_SHOT) });
    expect(one.calls.map((x) => x.method)).toEqual(["POST"]);
    const srv = chunkServer();
    const two = client(srv.handler);
    await two.c.uploadFile({ name: "a.bin", size: UPLOAD_SINGLE_SHOT + 1, data: pattern(UPLOAD_SINGLE_SHOT + 1) });
    expect(two.calls.filter((x) => x.method === "PUT").map((x) => x.size)).toEqual([256 * KiB, UPLOAD_SINGLE_SHOT + 1 - 256 * KiB]);
  });

  it("chunked > 1 MiB: create, PUT ?offset= chunks (256 KiB first, then growing), complete; Blob and reader sources", async () => {
    const size = 8 * MiB * 2 + 123;
    const src = pattern(size);
    for (const data of [new Blob([src]), async (s: number, e: number) => src.slice(s, e)] as const) {
      const srv = chunkServer();
      const { c, calls } = client(srv.handler);
      const progress: number[] = [];
      const r = await c.uploadFile({ name: "big.bin", size, data }, { onProgress: (s) => progress.push(s) });
      expect(r.size).toBe(size);
      expect(same(srv.stored, src)).toBe(true);
      expect(calls[0]!.path).toBe("/u/hermes-cloud/files/uploads");
      expect(calls.at(-1)!.path).toBe("/u/hermes-cloud/files/uploads/up1/complete");
      const puts = calls.filter((x) => x.method === "PUT");
      const sizes = puts.map((x) => x.size);
      expect(sizes[0]).toBe(256 * KiB);
      // Every chunk but the last is a 64 KiB multiple, at most the server's 8 MiB, and never shrinks on an instant link.
      for (const n of sizes.slice(0, -1)) { expect(n % (64 * KiB)).toBe(0); expect(n).toBeLessThanOrEqual(8 * MiB); }
      for (let i = 1; i < sizes.length - 1; i++) expect(sizes[i]!).toBeGreaterThanOrEqual(sizes[i - 1]!);
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(size);
      // Offsets follow the bytes sent.
      let off = 0;
      for (const p of puts) { expect(p.path).toBe(`/u/hermes-cloud/files/uploads/up1?offset=${off}`); off += p.size; }
      expect(progress.slice(0, 2)).toEqual([0, 256 * KiB]);
      expect(progress.at(-1)).toBe(size);
    }
  });

  it("chunked progress carries the chunk in flight", async () => {
    const size = 8 * MiB * 2 + 123;
    const srv = chunkServer();
    const { c, calls } = client(srv.handler);
    const seen: Array<[number, [number, number] | undefined]> = [];
    await c.uploadFile({ name: "big.bin", size, data: new Blob([pattern(size)]) }, { onProgress: (s, _t, i) => seen.push([s, i?.inFlight]) });
    const sizes = calls.filter((x) => x.method === "PUT").map((x) => x.size);
    // Each report names the chunk about to be sent; the last (everything acknowledged) names none.
    expect(seen[0]).toEqual([0, [0, 256 * KiB]]);
    let off = 0;
    sizes.forEach((n, i) => { expect(seen[i]![1]).toEqual([off, off + n]); expect(seen[i]![0]).toBe(off); off += n; });
    expect(seen.at(-1)).toEqual([size, undefined]);
  });

  it("refuses a 0-byte file without a request", async () => {
    const { c, calls } = client(() => j({}));
    await expect(c.uploadFile({ name: "qa-empty.txt", size: 0, data: new Uint8Array(0) })).rejects.toMatchObject({ status: 400, code: "empty_file" });
    expect(calls).toEqual([]);
  });

  it("listFiles builds q/kind/before; listFilesPage returns more; restoreFile and preview routes", async () => {
    const paths: string[] = [];
    const { c } = client(({ method, url }) => {
      paths.push(`${method} ${url.pathname}${url.search}`);
      if (url.pathname.endsWith("/restore")) return j(info("a.txt", 1));
      if (url.pathname.endsWith("/preview")) return new Response("%PDF", { headers: { "content-type": "application/pdf" } });
      return j({ files: [info("a.txt", 1)], more: true });
    });
    expect(await c.listFiles({ q: "  memo  ", kinds: ["pdf", "document"], before: "2026-01-01T00:00:00Z", beforeId: ID2, limit: 50 })).toHaveLength(1);
    expect(await c.listFilesPage({ sessionId: "s1", direction: "out" })).toMatchObject({ more: true });
    expect(await c.listFiles({ q: "   " })).toHaveLength(1);
    await c.restoreFile(ID1);
    expect(await (await c.fetchFile(ID1, { preview: true })).text()).toBe("%PDF");
    expect(c.fileUrl(ID1, { preview: true, download: true })).toBe(`https://edge/u/hermes-cloud/files/${ID1}/preview`);
    const p = (s: string) => decodeURIComponent(s).replace(/\+/g, " ");
    expect(paths.map(p)).toEqual([
      `GET /u/hermes-cloud/files?q=memo&kind=pdf,document&before=2026-01-01T00:00:00Z&beforeId=${ID2}&limit=50`,
      "GET /u/hermes-cloud/files?session=s1&direction=out",
      "GET /u/hermes-cloud/files",
      `POST /u/hermes-cloud/files/${ID1}/restore`,
      `GET /u/hermes-cloud/files/${ID1}/preview`,
    ]);
  });

  it("honours a smaller server chunkSize (and one below 256 KiB)", async () => {
    const size = 9 * MiB;
    const srv = chunkServer({ chunkSize: 4 * MiB });
    const { c, calls } = client(srv.handler);
    await c.uploadFile({ name: "big.bin", size, data: pattern(size) });
    const sizes = calls.filter((x) => x.method === "PUT").map((x) => x.size);
    expect(Math.max(...sizes)).toBe(4 * MiB);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(size);

    const tiny = chunkServer({ chunkSize: 100 * KiB });
    const t = client(tiny.handler);
    await t.c.uploadFile({ name: "big.bin", size: 2 * MiB, data: pattern(2 * MiB) });
    const ts = t.calls.filter((x) => x.method === "PUT").map((x) => x.size);
    expect(ts.slice(0, -1).every((n) => n === 100 * KiB)).toBe(true);
    expect(same(tiny.stored, pattern(2 * MiB))).toBe(true);
  });

  it("resumes from `received` on 409 (a chunk that landed although the response was lost); progress never goes back", async () => {
    const size = 8 * MiB * 2 + 10;
    const src = pattern(size);
    let lost = false;
    // 2nd PUT: the server stores the chunk but the client sees a network error → retry gets 409 with `received`.
    const srv = chunkServer();
    const base = srv.handler;
    const handler: Handler = async (req) => {
      const r = await base(req);
      if (req.method === "PUT" && req.url.searchParams.get("offset") === String(256 * KiB) && !lost) { lost = true; throw new TypeError("Failed to fetch"); }
      return r;
    };
    const { c, calls } = client(handler);
    const progress: number[] = [];
    const r = await c.uploadFile({ name: "big.bin", size, data: src }, { retryDelayMs: 1, onProgress: (s) => progress.push(s) });
    expect(r.size).toBe(size);
    expect(same(srv.stored, src)).toBe(true);
    const puts = calls.filter((x) => x.method === "PUT").map((x) => Number(x.path.split("=")[1]));
    expect(puts.slice(0, 3)).toEqual([0, 256 * KiB, 256 * KiB]);
    // The 409 resumes after the chunk that landed, and the next chunk is halved (256 KiB is the floor).
    expect(puts[3]).toBe(256 * KiB + 1 * MiB);
    expect(calls.filter((x) => x.method === "PUT")[3]!.size).toBe(512 * KiB);
    for (let i = 1; i < progress.length; i++) expect(progress[i]!).toBeGreaterThanOrEqual(progress[i - 1]!);
  });

  it("a chunk that needed a retry (5xx, then success) halves the next chunk", async () => {
    const size = 4 * MiB;
    const src = pattern(size);
    // PUT #2 (the 1 MiB chunk at 256 KiB) fails once with 502; its retry succeeds.
    const srv = chunkServer({ fail: (n) => (n === 1 ? new Response("{}", { status: 502 }) : null) });
    const { c, calls } = client(srv.handler);
    const r = await c.uploadFile({ name: "big.bin", size, data: src }, { retryDelayMs: 1 });
    expect(r.size).toBe(size);
    expect(same(srv.stored, src)).toBe(true);
    const puts = calls.filter((x) => x.method === "PUT");
    expect(puts.slice(0, 4).map((x) => Number(x.path.split("=")[1]))).toEqual([0, 256 * KiB, 256 * KiB, 256 * KiB + 1 * MiB]);
    expect(puts.slice(0, 4).map((x) => x.size)).toEqual([256 * KiB, 1 * MiB, 1 * MiB, 512 * KiB]);
  });

  it("a 409 to an earlier offset never moves progress backwards", async () => {
    const size = 2 * MiB;
    const src = pattern(size);
    let rewound = false;
    const srv = chunkServer();
    const handler: Handler = async (req) => {
      // After the 2nd chunk is stored, pretend the server lost it: the 3rd PUT gets 409 received=256 KiB.
      if (req.method === "PUT" && Number(req.url.searchParams.get("offset")) > 256 * KiB && !rewound && srv.puts === 2) {
        rewound = true;
        return j({ error: { code: "offset_mismatch", message: "bad offset" }, received: 256 * KiB }, 409);
      }
      return srv.handler(req);
    };
    const { c } = client(handler);
    const progress: number[] = [];
    const r = await c.uploadFile({ name: "big.bin", size, data: src }, { onProgress: (s) => progress.push(s) });
    expect(rewound).toBe(true);
    expect(r.size).toBe(size);
    expect(same(srv.stored, src)).toBe(true);
    for (let i = 1; i < progress.length; i++) expect(progress[i]!).toBeGreaterThanOrEqual(progress[i - 1]!);
  });

  it("retries a chunk on 5xx / network errors up to 3 times, then fails and deletes the upload", async () => {
    const size = 8 * MiB + 1;
    const ok = chunkServer({ fail: (n) => (n === 0 ? new Response("{}", { status: 502 }) : n === 1 ? "network" : null) });
    const a = client(ok.handler);
    await a.c.uploadFile({ name: "big.bin", size, data: pattern(size) }, { retryDelayMs: 1 });
    expect(ok.stored.byteLength).toBe(size);

    const bad = chunkServer({ fail: () => j({ error: { code: "internal", message: "boom" } }, 500) });
    const b = client(bad.handler);
    await expect(b.c.uploadFile({ name: "big.bin", size, data: pattern(size) }, { retryDelayMs: 1 })).rejects.toMatchObject({ status: 500 });
    expect(bad.puts).toBe(4);
    await new Promise((r) => setTimeout(r, 5));
    expect(bad.deleted).toBe(true);
  });

  it("does not retry 4xx", async () => {
    const { c, calls } = client(() => j({ error: { code: "too_large", message: "too big" } }, 413));
    await expect(c.uploadFile({ name: "x", size: 1, data: new Uint8Array(1) }, { retryDelayMs: 1 })).rejects.toMatchObject({ status: 413, code: "too_large" });
    expect(calls).toHaveLength(1);
  });

  it("abort mid-upload stops and DELETEs the upload", async () => {
    const size = 8 * MiB * 3;
    const ac = new AbortController();
    const srv = chunkServer({ fail: (n) => { if (n === 1) ac.abort(); return null; } });
    const { c, calls } = client(srv.handler);
    await expect(c.uploadFile({ name: "big.bin", size, data: pattern(size) }, { signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((r) => setTimeout(r, 5));
    expect(srv.deleted).toBe(true);
    expect(calls.some((x) => x.path.endsWith("/complete"))).toBe(false);
  });

  it("an already-aborted signal does nothing", async () => {
    const ac = new AbortController(); ac.abort();
    const { c, calls } = client(() => j({}));
    await expect(c.uploadFile({ name: "x", size: 1, data: new Uint8Array(1) }, { signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(0);
  });
});

describe("nextChunkSize", () => {
  const M = MiB;
  it("aims at ~1.5 s of throughput, 64 KiB multiples, 256 KiB..max, at most ×4 per step", () => {
    expect(nextChunkSize(8 * M, 8 * M, 30000, 8 * M)).toBe(393216); // 2.2 Mbit/s phone uplink
    expect(nextChunkSize(1 * M, 64 * KiB, 60000, 8 * M)).toBe(256 * KiB);
    expect(nextChunkSize(256 * KiB, 256 * KiB, 0, 8 * M)).toBe(1 * M); // instant: ×4
    expect(nextChunkSize(1 * M, 1 * M, 1, 8 * M)).toBe(4 * M);
    expect(nextChunkSize(4 * M, 4 * M, 1, 8 * M)).toBe(8 * M);
    expect(nextChunkSize(256 * KiB, 256 * KiB, 1000, 8 * M)).toBe(384 * KiB);
    expect(nextChunkSize(256 * KiB, 256 * KiB, 1000, 100 * KiB)).toBe(100 * KiB); // server chunk below 256 KiB
    for (const [p, b, ms] of [[300000, 123457, 777], [5 * M, 3 * M, 2100], [256 * KiB, 1, 99999]] as const) {
      const n = nextChunkSize(p, b, ms, 8 * M);
      expect(n % (64 * KiB)).toBe(0);
      expect(n).toBeGreaterThanOrEqual(256 * KiB);
      expect(n).toBeLessThanOrEqual(8 * M);
    }
  });
});

const bytes = (...xs: Array<number | string>) => {
  const out: number[] = [];
  for (const x of xs) typeof x === "string" ? out.push(...Array.from(x, (c) => c.charCodeAt(0))) : out.push(x);
  return new Uint8Array(out);
};
const utf8 = (s: string) => new TextEncoder().encode(s);

describe("sniffContent / contentMismatch", () => {
  it("recognises formats from the first bytes", () => {
    expect(sniffContent(bytes("%PDF-1.7\n"))).toBe("pdf");
    expect(sniffContent(new Uint8Array([...new Uint8Array(1000).fill(32), ...bytes("%PDF-1.4")]))).toBe("pdf"); // junk before the header
    expect(sniffContent(bytes(0x89, "PNG", 13, 10, 26, 10))).toBe("image");
    expect(sniffContent(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image");
    expect(sniffContent(bytes("GIF89a"))).toBe("image");
    expect(sniffContent(bytes("RIFF", 0, 0, 0, 0, "WEBPVP8 "))).toBe("image");
    expect(sniffContent(bytes(0, 0, 0, 24, "ftypheic"))).toBe("media");
    expect(sniffContent(bytes(0, 0, 0, 24, "ftypisom"))).toBe("media");
    expect(sniffContent(bytes("ID3", 4, 0))).toBe("media");
    expect(sniffContent(bytes(0xff, 0xfb, 0x90, 0x64))).toBe("media");
    expect(sniffContent(bytes("PK", 3, 4, 20, 0))).toBe("zip");
    expect(sniffContent(bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1))).toBe("ole");
    expect(sniffContent(utf8("Meeting notes\n- one\n- two\n"))).toBe("text");
    expect(sniffContent(bytes(0xff, 0xfe, "h", 0, "i", 0))).toBe("text"); // UTF-16 BOM
    expect(sniffContent(bytes(0, 1, 2, 3, 0xfe, 0x80, 7))).toBe("binary");
    expect(sniffContent(new Uint8Array(0))).toBe("unknown");
  });

  it("UTF-8 text cut mid-character at 4096 bytes is still text", () => {
    const full = utf8("é".repeat(3000)); // 2 bytes each
    const head = full.subarray(0, 4095); // ends on a lead byte
    expect(head[head.length - 1]).toBe(0xc3);
    expect(sniffContent(head)).toBe("text");
  });

  it("judges only .pdf, raster images and docx/xlsx/pptx", () => {
    const text = utf8("just some words");
    const pdf = bytes("%PDF-1.7");
    const png = bytes(0x89, "PNG", 13, 10, 26, 10);
    const jpg = bytes(0xff, 0xd8, 0xff, 0xe0);
    const zip = bytes("PK", 3, 4);
    expect(contentMismatch("notes.pdf", text)).toEqual({ ext: "pdf", expected: "pdf", actual: "text" });
    expect(contentMismatch("notes.PDF", png)).toEqual({ ext: "pdf", expected: "pdf", actual: "image" });
    expect(contentMismatch("report.pdf", pdf)).toBeNull();
    expect(contentMismatch("cat.png", png)).toBeNull();
    expect(contentMismatch("cat.png", jpg)).toBeNull(); // any raster passes: the instance renames it
    expect(contentMismatch("cat.png", text)).toEqual({ ext: "png", expected: "image", actual: "text" });
    expect(contentMismatch("IMG_1.jpg", bytes(0, 0, 0, 24, "ftypheic"))).toEqual({ ext: "jpg", expected: "image", actual: "media" });
    expect(contentMismatch("a.xlsx", zip)).toBeNull(); // a docx named .xlsx: both zip
    expect(contentMismatch("a.docx", bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1))).toEqual({ ext: "docx", expected: "zip", actual: "ole" });
    expect(contentMismatch("a.doc", text)).toBeNull(); // legacy Office is not judged
    expect(contentMismatch("a.txt", pdf)).toBeNull();
    expect(contentMismatch("noext", pdf)).toBeNull();
    expect(contentMismatch("empty.pdf", new Uint8Array(0))).toBeNull();
  });
});

describe("uploadFile onContentCheck", () => {
  it("runs once with the result before any request, and never blocks the upload", async () => {
    const order: string[] = [];
    const { c } = client(() => { order.push("request"); return j(info("notes.pdf", 15)); });
    const seen: unknown[] = [];
    await c.uploadFile({ name: "notes.pdf", size: 15, data: new Blob(["just some words"]) }, { onContentCheck: (m) => { order.push("check"); seen.push(m); } });
    expect(order).toEqual(["check", "request"]);
    expect(seen).toEqual([{ ext: "pdf", expected: "pdf", actual: "text" }]);
  });

  it("reads at most 4 KiB from a reader, and a failing head read gives null", async () => {
    const reads: Array<[number, number]> = [];
    const srv = chunkServer();
    const a = client(srv.handler);
    const src = pattern(2 * MiB);
    let seen: unknown = "unset";
    await a.c.uploadFile({ name: "x.bin", size: src.length, data: async (s, e) => { reads.push([s, e]); return src.slice(s, e); } }, { onContentCheck: (m) => { seen = m; } });
    expect(reads[0]).toEqual([0, 4096]);
    expect(seen).toBeNull();

    let first = true;
    const b = client(() => j(info("x.pdf", 5)));
    let got: unknown = "unset";
    const r = await b.c.uploadFile({ name: "x.pdf", size: 5, data: async () => { if (first) { first = false; throw new Error("busy"); } return utf8("hello"); } }, { onContentCheck: (m) => { got = m; } });
    expect(got).toBeNull();
    expect(r.id).toBe(ID1);
  });
});

describe("file endpoints", () => {
  it("meta, list, delete, resolve, fetch, url, auth headers", async () => {
    const { c, calls } = client(({ url, method }) => {
      if (url.pathname.endsWith("/meta")) return j(info("a", 1));
      if (url.pathname === "/u/hermes-cloud/files" && method === "GET") return j({ files: [info("a", 1)] });
      if (url.pathname.endsWith("/resolve")) return j(info("r.png", 1));
      if (method === "DELETE") return j({ ok: true });
      return new Response("bytes");
    });
    expect((await c.fileMeta(ID1)).name).toBe("a");
    expect(await c.listFiles({ sessionId: "s 1", direction: "out", limit: 5 })).toHaveLength(1);
    expect(await c.deleteFile(ID1)).toEqual({ ok: true });
    expect((await c.resolveFile("/opt/data/x.png")).name).toBe("r.png");
    expect(await (await c.fetchFile(ID1, { download: true })).text()).toBe("bytes");
    await c.fetchFile(ID1, { thumb: true });
    expect(calls.map((x) => `${x.method} ${x.path}`)).toEqual([
      `GET /u/hermes-cloud/files/${ID1}/meta`,
      "GET /u/hermes-cloud/files?session=s+1&direction=out&limit=5",
      `DELETE /u/hermes-cloud/files/${ID1}`,
      "POST /u/hermes-cloud/files/resolve",
      `GET /u/hermes-cloud/files/${ID1}?download=1`,
      `GET /u/hermes-cloud/files/${ID1}/thumb`,
    ]);
    expect(c.fileUrl(ID1, { download: true })).toBe(`https://edge/u/hermes-cloud/files/${ID1}?download=1`);
    expect(await c.authHeaders()).toEqual({});
  });

  it("public links: create, list (one file or all), revoke", async () => {
    const link = { id: "0b3f4d2e-1c1a-4c55-9d7e-3a1f2b3c4d5e", fileId: ID1, url: "https://web/s/" + "A".repeat(43), opens: 0 };
    const bodies: string[] = [];
    const { c, calls } = client(({ url, method, body }) => {
      if (method === "POST") { bodies.push(new TextDecoder().decode(body!)); return j(link); }
      if (method === "DELETE") return j({ ok: true });
      return j({ links: url.pathname.endsWith("/links") ? [link] : [] });
    });
    expect((await c.createFileLink(ID1, { expiresInDays: 30 })).url).toBe(link.url);
    await c.createFileLink(ID1);
    expect(await c.listFileLinks(ID1)).toEqual([link]);
    expect(await c.listFileLinks()).toEqual([link]);
    expect(await c.revokeFileLink(link.id)).toEqual({ ok: true });
    expect(bodies).toEqual(['{"expiresInDays":30}', "{}"]);
    expect(calls.map((x) => `${x.method} ${x.path}`)).toEqual([
      `POST /u/hermes-cloud/files/${ID1}/links`,
      `POST /u/hermes-cloud/files/${ID1}/links`,
      `GET /u/hermes-cloud/files/${ID1}/links`,
      "GET /u/hermes-cloud/files/links",
      `DELETE /u/hermes-cloud/files/links/${link.id}`,
    ]);
  });

  it("chat sends attachments and metadata only when there are some", async () => {
    const bodies: unknown[] = [];
    const fake = (async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response("event: run.completed\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof fetch;
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
    await c.chat("s", "hi", () => undefined);
    await c.chat("s", "", () => undefined, undefined, [ID1]);
    await c.chat("s", "x", () => undefined, undefined, []);
    await c.chat("s", "y", () => undefined, undefined, undefined, { edu: { mode: "socratic", setId: "s1" } });
    await c.chat("s", "z", () => undefined, undefined, [ID1], {});
    expect(bodies).toEqual([
      { message: "hi" }, { message: "", attachments: [ID1] }, { message: "x" },
      { message: "y", metadata: { edu: { mode: "socratic", setId: "s1" } } }, { message: "z", attachments: [ID1] },
    ]);
  });
});

describe("helpers", () => {
  const block = `<attachments>
- report.pdf | PDF, 12 pages, 2.3 MB | /opt/data/files/${ID1}/report.pdf | hermes-file:${ID1}
- a | b.png | image 4032×3024, 3.1 MB | /opt/data/files/${ID2}/a_b.png | hermes-file:${ID2}
</attachments>
--- report.pdf ---
Quarterly numbers <attachments> are up.`;

  it("parseAttachments drops upstream's native image lines (BUG-BFM-8)", () => {
    const mark = (n: string) => `[Image attached at: /opt/data/cache/documents/native-inputs/b4/${n}.png]`;
    expect(parseAttachments(`hi\n\n${mark("api_b4")}\n\n${block}`)).toMatchObject({ text: "hi", files: [{ id: ID1 }, { id: ID2 }] });
    // Several images, CRLF, text after the markers.
    expect(parseAttachments(`hi\r\n${mark("a")}\r\n${mark("b")}\r\n\r\nmore\r\n${block}`).text).toBe("hi\n\nmore");
    // A marker only, no block.
    expect(parseAttachments(mark("a"))).toEqual({ text: "", files: [] });
    expect(parseAttachments(`${mark("a")}\nwhat is this?`)).toEqual({ text: "what is this?", files: [] });
    // Typed mid-line, or not an absolute path: the user's text stays.
    expect(parseAttachments("see [Image attached at: /x] inline").text).toBe("see [Image attached at: /x] inline");
    expect(parseAttachments("[Image attached at: here]").text).toBe("[Image attached at: here]");
    // The user's own blank lines stay as typed.
    expect(parseAttachments(`a\n\n\n\nb\n\n${block}`).text).toBe("a\n\n\n\nb");
    // A remote image URL hint (other API callers), and its http-less lookalike stays.
    expect(parseAttachments("[Image attached: https://x.com/a.png]\nwhat is it?").text).toBe("what is it?");
    expect(parseAttachments("[Image attached: cat]").text).toBe("[Image attached: cat]");
    // The line after a marker keeps its indentation (an indented code block stays one).
    expect(parseAttachments(`${mark("a")}\n    code\n`).text).toBe("    code");
    expect(parseAttachments(`look:\n${mark("a")}\n\n    code`).text).toBe("look:\n\n    code");
  });

  it("parseAttachments strips the block + digest and lists the files", () => {
    const r = parseAttachments(`Summarize these please\n\n${block}`);
    expect(r.text).toBe("Summarize these please");
    expect(r.files).toEqual([
      { id: ID1, name: "report.pdf", summary: "PDF, 12 pages, 2.3 MB", path: `/opt/data/files/${ID1}/report.pdf` },
      { id: ID2, name: "a | b.png", summary: "image 4032×3024, 3.1 MB", path: `/opt/data/files/${ID2}/a_b.png` },
    ]);
    // Concatenated without a separator (contentText joins parts with "").
    expect(parseAttachments(`hello${block}`).text).toBe("hello");
    // Attachments only.
    expect(parseAttachments(block)).toMatchObject({ text: "", files: [{ id: ID1 }, { id: ID2 }] });
    // No block / a user typing the tag / bad ids: untouched.
    expect(parseAttachments("plain")).toEqual({ text: "plain", files: [] });
    expect(parseAttachments("I typed <attachments> myself").text).toBe("I typed <attachments> myself");
    expect(parseAttachments("x\n<attachments>\n- a | b | /p | hermes-file:nope\n</attachments>").files).toEqual([]);
    // CRLF
    expect(parseAttachments(`hi\r\n<attachments>\r\n- r.pdf | PDF | /p/r.pdf | hermes-file:${ID1}\r\n</attachments>`)).toMatchObject({ text: "hi", files: [{ id: ID1, name: "r.pdf" }] });
  });

  it("hermesFileIds / hermesFileId", () => {
    expect(hermesFileIds(`See [r](hermes-file:${ID1}) and ![c](hermes-file:${ID2}) and [again](hermes-file:${ID1}) hermes-file:f_short`)).toEqual([ID1, ID2]);
    expect(hermesFileId(`hermes-file:${ID1}`)).toBe(ID1);
    expect(hermesFileId(`hermes-file:${ID1}?x=1`)).toBe(ID1);
    expect(hermesFileId("hermes-file:../etc")).toBeNull();
    expect(hermesFileId("https://x")).toBeNull();
    expect(FILE_ID_RE.test(ID1)).toBe(true);
    expect(FILE_ID_RE.test("f_ABCDEFGHIJKLMNOPQRST")).toBe(false);
  });

  it("mediaPaths", () => {
    expect(mediaPaths("Here you go\nMEDIA:/opt/data/out/a.png\n  MEDIA: /tmp/b c.mp3  \nnot MEDIA:/x\nMEDIA:/opt/data/out/a.png")).toEqual(["/opt/data/out/a.png", "/tmp/b c.mp3"]);
    expect(mediaPaths("MEDIA:relative/path")).toEqual([]);
  });

  it("fileKindOf", () => {
    const cases: Array<[string, string, string]> = [
      ["a.PNG", "", "image"], ["x.heic", "", "image"], ["r.pdf", "", "pdf"], ["d.docx", "", "document"], ["s.xlsx", "", "spreadsheet"],
      ["t.csv", "", "spreadsheet"], ["p.pptx", "", "presentation"], ["a.mp3", "", "audio"], ["v.mov", "", "video"], ["z.tar.gz", "", "archive"],
      ["m.stl", "", "model3d"], ["n.md", "", "text"], ["c.py", "", "code"], ["d.json", "", "data"], ["f.woff2", "", "font"],
      ["blob", "image/jpeg", "image"], ["blob", "application/pdf", "pdf"], ["blob", "audio/ogg; codecs=opus", "audio"],
      ["blob", "text/plain", "text"], ["blob", "application/octet-stream", "other"], ["noext", "", "other"],
    ];
    for (const [n, m, k] of cases) expect([n, m, fileKindOf(n, m)]).toEqual([n, m, k]);
  });

  it("formatBytes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2.3 * MiB)).toBe("2.3 MB");
    expect(formatBytes(12 * MiB)).toBe("12 MB");
    expect(formatBytes(1024 * MiB)).toBe("1 GB");
    expect(formatBytes(undefined)).toBe("");
  });
});
