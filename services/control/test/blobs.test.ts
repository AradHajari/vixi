// Shared control blob store (services/blobs.ts, blob-rows.ts, routes/blobs.ts): drivers, SigV4, signed URLs and the
// /v1/blobs + /internal/blobs routes (owner read, signed links + expiry, other users 404, reader registry).
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "../src/env";
import { BlobStore, FsBlobDriver, makeBlobStore, MemoryBlobDriver, S3BlobDriver, sigv4Authorization } from "../src/services/blobs";
import { putUserBlob, registerBlobReader, setBlobUploadHandler, sniffMime } from "../src/services/blob-rows";
import { instanceToken, instHeaders, makeApp, MutableClock, signup, TEST_SECRETS, type TestApp } from "./helpers";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("not really pixels")]);
const PDF = Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF", "latin1");
const T0 = Date.parse("2026-10-15T12:00:00Z");

describe("blob drivers", () => {
  it("fs driver round-trips bytes + mime and refuses traversal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "blobs-"));
    const d = new FsBlobDriver(dir);
    await d.put("a/b/c.pdf", PDF, "application/pdf");
    expect((await readFile(join(dir, "a/b/c.pdf"))).equals(PDF)).toBe(true);
    const o = await d.get("a/b/c.pdf");
    expect(o?.mime).toBe("application/pdf");
    expect(o?.bytes).toBe(PDF.length);
    await d.delete("a/b/c.pdf");
    expect(await d.get("a/b/c.pdf")).toBeNull();
    for (const bad of ["../x", "a/../../x", "/abs", "a//b", "a/", ".hidden"]) await expect(d.put(bad, PDF, "x")).rejects.toThrow(/Invalid blob key/);
  });

  it("memory driver and store: put returns size + sha256, signed URLs verify until exp", async () => {
    let now = T0;
    const s = new BlobStore(new MemoryBlobDriver(), { signingSecret: "k".repeat(32), ttlSec: 60, baseUrl: "https://api.test/", now: () => now });
    const put = await s.put("u/x.png", PNG, "image/png");
    expect(put).toEqual({ key: "u/x.png", bytes: PNG.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await s.get("u/x.png"))!.body.equals(PNG)).toBe(true);
    const u = new URL(s.signedUrl("u/x.png"));
    expect(u.origin + u.pathname).toBe("https://api.test/v1/blobs/u/x.png");
    const exp = u.searchParams.get("exp")!, sig = u.searchParams.get("sig")!;
    expect(Number(exp)).toBe(T0 / 1000 + 60);
    expect(s.verify("u/x.png", exp, sig, now)).toBe(true);
    expect(s.verify("u/y.png", exp, sig, now)).toBe(false);
    expect(s.verify("u/x.png", String(Number(exp) + 1), sig, now)).toBe(false);
    expect(s.verify("u/x.png", exp, undefined, now)).toBe(false);
    now += 61_000;
    expect(s.verify("u/x.png", exp, sig, now)).toBe(false);
    await s.delete("u/x.png");
    expect(await s.get("u/x.png")).toBeNull();
  });

  it("makeBlobStore picks fs by default and s3 when configured; s3 without credentials refuses to start", () => {
    const base = { DATABASE_URL: "postgres://x/y", REDIS_URL: "redis://x", ...TEST_SECRETS };
    expect(makeBlobStore(loadEnv(base), Date.now).driver.name).toBe("fs");
    expect(makeBlobStore(loadEnv({ ...base, BLOB_DRIVER: "s3", BLOB_S3_ENDPOINT: "https://a.r2.cloudflarestorage.com", BLOB_S3_BUCKET: "tavix-blobs", BLOB_S3_ACCESS_KEY: "AK", BLOB_S3_SECRET: "SK" }), Date.now).driver.name).toBe("s3");
    expect(makeBlobStore(loadEnv({ ...base, BLOB_S3_ENDPOINT: "https://a.r2.cloudflarestorage.com", BLOB_S3_BUCKET: "b", BLOB_S3_ACCESS_KEY: "AK", BLOB_S3_SECRET: "SK" }), Date.now).driver.name).toBe("s3");
    expect(() => makeBlobStore(loadEnv({ ...base, BLOB_DRIVER: "s3" }), Date.now)).toThrow(/BLOB_S3_ENDPOINT/);
  });

  it("sniffs types from bytes, not the client's header", () => {
    expect(sniffMime(PNG)).toBe("image/png");
    expect(sniffMime(PDF)).toBe("application/pdf");
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMime(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
  });
});

describe("S3/R2 SigV4", () => {
  it("matches the AWS documentation example (GET Object)", () => {
    const auth = sigv4Authorization({
      method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt",
      headers: { range: "bytes=0-9", "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "x-amz-date": "20130524T000000Z" },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      accessKey: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", amzDate: "20130524T000000Z",
    });
    expect(auth).toBe("AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });

  it("driver issues path-style signed PUT/GET/DELETE against R2", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const objects = new Map<string, Uint8Array>();
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const k = new URL(url).pathname;
      if (init.method === "PUT") { objects.set(k, init.body as Uint8Array); return new Response(null, { status: 200 }); }
      if (init.method === "GET") return objects.has(k) ? new Response(objects.get(k) as unknown as BodyInit, { status: 200, headers: { "content-type": "image/png" } }) : new Response("", { status: 404 });
      objects.delete(k); return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const d = new S3BlobDriver({ endpoint: "https://acct.r2.cloudflarestorage.com/", bucket: "tavix-blobs", accessKey: "AK", secret: "SK", region: "auto" }, fakeFetch, () => T0);
    await d.put("knowledge/o/s/ab.png", Buffer.from("hello"), "image/png");
    expect(calls[0]!.url).toBe("https://acct.r2.cloudflarestorage.com/tavix-blobs/knowledge/o/s/ab.png");
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/20261015\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(h["x-amz-content-sha256"]).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    expect((await d.get("knowledge/o/s/ab.png"))!.body.toString()).toBe("hello");
    await d.delete("knowledge/o/s/ab.png");
    expect(await d.get("knowledge/o/s/ab.png")).toBeNull();
    await expect(d.put("../etc/passwd", Buffer.from(""), "x")).rejects.toThrow(/Invalid blob key/);
  });

  it("PUT works through Node's real fetch with undici 8 as the global dispatcher (staging 500 on uploads)", async () => {
    await import("undici"); // what drivers/docker.ts does in the server: undici 8 installs itself as the global dispatcher
    const got: Array<{ method: string; len: string | undefined; bytes: number }> = [];
    const srv = createServer((q, r) => { let n = 0; q.on("data", (c: Buffer) => { n += c.length; }); q.on("end", () => { got.push({ method: q.method!, len: q.headers["content-length"], bytes: n }); r.end(); }); });
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
    try {
      const port = (srv.address() as AddressInfo).port;
      const d = new S3BlobDriver({ endpoint: `http://127.0.0.1:${port}`, bucket: "b", accessKey: "AK", secret: "SK", region: "auto" });
      await d.put("knowledge/o/s/doc", Buffer.from("# hello"), "text/markdown");
      expect(got).toEqual([{ method: "PUT", len: "7", bytes: 7 }]);
    } finally { srv.close(); }
  });
});

describe("/v1/blobs routes", () => {
  const clock = new MutableClock(T0);
  let t: TestApp;
  // These cover the default upload handler; education installs its own (image normalization, edu/ keys) when its
  // routes register, which test/edu-capture.test.ts covers.
  let restore: () => void = () => {};
  beforeAll(async () => { t = await makeApp({ clock, env: { BLOB_SIGNED_TTL_SEC: "120", BLOB_MAX_BYTES: "4096" } }); restore = setBlobUploadHandler(putUserBlob); });
  afterAll(async () => { restore(); await t?.close(); });
  const post = (url: string, headers: Record<string, string>, body: Buffer, type = "image/png") =>
    t.app.inject({ method: "POST", url, headers: { ...headers, "content-type": type }, payload: body });
  const get = (url: string, headers: Record<string, string> = {}) => t.app.inject({ method: "GET", url, headers });
  const path = (signed: string) => { const u = new URL(signed); return u.pathname + u.search; };

  it("owner uploads and reads; another user gets 404; anonymous gets 401", async () => {
    const alice = await signup(t), bob = await signup(t);
    const up = await post("/v1/blobs", alice.headers, PNG, "application/octet-stream");
    expect(up.statusCode, up.body).toBe(201);
    const { key, mime, bytes, url } = up.json() as { key: string; mime: string; bytes: number; url: string };
    expect(key).toMatch(/^u\/[0-9a-f-]{36}\.png$/);
    expect([mime, bytes]).toEqual(["image/png", PNG.length]);
    expect(url).toMatch(/^https:\/\/api\.test\/v1\/blobs\/u\//);

    const own = await get(`/v1/blobs/${key}`, alice.headers);
    expect(own.statusCode).toBe(200);
    expect(own.headers["content-type"]).toBe("image/png");
    expect(own.headers["content-security-policy"]).toContain("sandbox");
    expect(own.rawPayload.equals(PNG)).toBe(true);
    expect((await get(`/v1/blobs/${key}`, bob.headers)).statusCode).toBe(404);
    expect((await get("/v1/blobs/u/nope.png", alice.headers)).statusCode).toBe(404);
    expect((await get(`/v1/blobs/${key}`)).statusCode).toBe(401);
  });

  it("signed URLs work without a session until BLOB_SIGNED_TTL_SEC, and are bound to the key", async () => {
    const alice = await signup(t);
    const a = (await post("/v1/blobs", alice.headers, PDF, "application/pdf")).json() as { key: string; url: string };
    const b = (await post("/v1/blobs", alice.headers, PNG)).json() as { key: string };
    expect((await get(path(a.url))).statusCode).toBe(200);
    expect((await get(path(a.url).replace(a.key, b.key))).statusCode).toBe(403);
    expect((await get(`/v1/blobs/${a.key}?exp=99999999999&sig=forged`)).statusCode).toBe(403);
    clock.advance(121_000);
    expect((await get(path(a.url))).statusCode).toBe(403);
    // fresh link from the store itself
    expect((await get(path(t.ctx.blobs.signedUrl(a.key)))).statusCode).toBe(200);
  });

  it("registered readers extend access (education hook) without touching the owner rule", async () => {
    const alice = await signup(t), carol = await signup(t), dave = await signup(t);
    const { key } = (await post("/v1/blobs", alice.headers, PNG)).json() as { key: string };
    expect((await get(`/v1/blobs/${key}`, carol.headers)).statusCode).toBe(404);
    const off = registerBlobReader((_ctx, userId, row) => userId === carol.auth.user.id && row.ownerId === alice.auth.user.id);
    try {
      expect((await get(`/v1/blobs/${key}`, carol.headers)).statusCode).toBe(200);
      expect((await get(`/v1/blobs/${key}`, dave.headers)).statusCode).toBe(404);
    } finally { off(); }
    expect((await get(`/v1/blobs/${key}`, carol.headers)).statusCode).toBe(404);
  });

  it("refuses unknown types, empty and oversized bodies; delete is owner-only and soft-deletes the row", async () => {
    const alice = await signup(t), bob = await signup(t);
    expect((await post("/v1/blobs", alice.headers, Buffer.from("<svg onload=alert(1)>"))).statusCode).toBe(400);
    expect((await post("/v1/blobs", alice.headers, Buffer.alloc(0))).statusCode).toBe(400);
    expect((await post("/v1/blobs", alice.headers, Buffer.concat([PNG, Buffer.alloc(5000)]))).statusCode).toBe(413);
    expect((await post("/v1/blobs", {}, PNG)).statusCode).toBe(401);
    const { key, url } = (await post("/v1/blobs", alice.headers, PNG)).json() as { key: string; url: string };
    expect((await t.app.inject({ method: "DELETE", url: `/v1/blobs/${key}`, headers: bob.headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/blobs/${key}`, headers: alice.headers })).statusCode).toBe(204);
    expect((await get(`/v1/blobs/${key}`, alice.headers)).statusCode).toBe(404);
    expect((await get(path(url))).statusCode).toBe(404);
    expect(await t.ctx.blobs.get(key)).toBeNull();
  });

  it("POST /internal/blobs stores a file owned by the instance's user", async () => {
    const alice = await signup(t);
    const ai = instHeaders(instanceToken(t, alice.auth.user.id));
    const up = await post("/internal/blobs", ai, PDF, "application/pdf");
    expect(up.statusCode, up.body).toBe(201);
    const { key } = up.json() as { key: string };
    expect((await get(`/v1/blobs/${key}`, alice.headers)).statusCode).toBe(200);
    expect((await post("/internal/blobs", {}, PDF, "application/pdf")).statusCode).toBe(401);
  });
});
