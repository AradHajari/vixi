import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "@/components/markdown";
import { EMPTY_PAYLOAD_SHA256, encodeKeyPath, signRequest } from "@/lib/s3-sign";
import { DirectoryShareStore, S3ShareStore } from "@/lib/share-store";
import { CreateShare, filePreview, parseSnapshot, SHARE_TOKEN_RE, shareState, tokenFor } from "@/lib/shares";

const AWS = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" };
const AWS_DATE = new Date("2013-05-24T00:00:00Z");

describe("SigV4 (AWS documentation vectors)", () => {
  it("signs GET Object", () => {
    const h = signRequest("GET", new URL("https://examplebucket.s3.amazonaws.com/test.txt"), { Range: "bytes=0-9" }, EMPTY_PAYLOAD_SHA256, AWS, AWS_DATE);
    expect(h.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("signs PUT Object with an encoded key", () => {
    const url = new URL(`https://examplebucket.s3.amazonaws.com/${encodeKeyPath("test$file.text")}`);
    const h = signRequest(
      "PUT",
      url,
      { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
      "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
      AWS,
      AWS_DATE,
    );
    expect(h.authorization).toContain("SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class");
    expect(h.authorization).toContain("Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });
});

describe("share stores", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = "";
  });

  it("directory store round-trips, deletes idempotently and refuses path escapes", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "vixi-shares-"));
    const store = new DirectoryShareStore(dir);
    await store.put("shares/u1/a", new TextEncoder().encode("hello"), "text/plain");
    expect(Buffer.from((await store.get("shares/u1/a")) ?? []).toString()).toBe("hello");
    await store.delete("shares/u1/a");
    await store.delete("shares/u1/a");
    expect(await store.get("shares/u1/a")).toBeNull();
    await expect(store.put("../escape", new Uint8Array(), "x/y")).rejects.toThrow(/invalid/);
    await expect(store.get("shares/../../etc/passwd")).rejects.toThrow(/invalid/);
  });

  it("R2 store sends signed path-style requests and maps 404 to null", async () => {
    const calls: { url: string; method: string; auth: string }[] = [];
    const fake = (async (url: URL, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      calls.push({ url: String(url), method: String(init.method), auth: headers.authorization ?? "" });
      return new Response(init.method === "GET" ? null : "", { status: init.method === "GET" ? 404 : 200 });
    }) as unknown as typeof fetch;
    const store = new S3ShareStore("https://acct.r2.cloudflarestorage.com/", "vixi-shares", { ...AWS, region: "auto" }, fake);
    await store.put("shares/u1/x", new Uint8Array([1, 2]), "application/json");
    expect(await store.get("shares/u1/x")).toBeNull();
    await store.delete("shares/u1/x");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "PUT https://acct.r2.cloudflarestorage.com/vixi-shares/shares/u1/x",
      "GET https://acct.r2.cloudflarestorage.com/vixi-shares/shares/u1/x",
      "DELETE https://acct.r2.cloudflarestorage.com/vixi-shares/shares/u1/x",
    ]);
    expect(calls.every((c) => c.auth.includes("/auto/s3/aws4_request"))).toBe(true);
  });
});

describe("share links", () => {
  it("derives a stable 43-character token per id", () => {
    const a = tokenFor("11111111-1111-4111-8111-111111111111");
    expect(a).toMatch(SHARE_TOKEN_RE);
    expect(tokenFor("11111111-1111-4111-8111-111111111111")).toBe(a);
    expect(tokenFor("22222222-2222-4222-8222-222222222222")).not.toBe(a);
  });

  it("previews only safe types inline", () => {
    expect(filePreview("image/png")).toBe("image");
    expect(filePreview("text/markdown")).toBe("markdown");
    expect(filePreview("application/pdf")).toBe("pdf");
    for (const mime of ["text/html", "image/svg+xml", "application/xhtml+xml", "application/javascript"]) {
      expect(filePreview(mime)).toBe("none");
    }
  });

  it("reads expiry and revocation", () => {
    const now = new Date("2026-01-02T00:00:00Z");
    expect(shareState({ revokedAt: null, expiresAt: null }, now)).toBe("active");
    expect(shareState({ revokedAt: null, expiresAt: new Date("2026-01-01T00:00:00Z") }, now)).toBe("expired");
    expect(shareState({ revokedAt: new Date("2025-12-01T00:00:00Z"), expiresAt: null }, now)).toBe("revoked");
  });

  it("accepts the v1 chat snapshot and refuses other shapes", () => {
    const chat = { v: 1, title: "Trip", messages: [{ role: "user", text: "hi" }, { role: "assistant", text: "hello", tools: ["web_search"] }] };
    expect(CreateShare.safeParse({ kind: "chat", chat }).success).toBe(true);
    expect(CreateShare.safeParse({ kind: "chat", expiresInDays: 3, chat }).success).toBe(false);
    expect(CreateShare.safeParse({ kind: "chat", chat: { ...chat, messages: [{ role: "tool", text: "secret" }] } }).success).toBe(false);
    expect(CreateShare.safeParse({ kind: "chat", chat: { ...chat, messages: [] } }).success).toBe(false);
    expect(parseSnapshot(new TextEncoder().encode(JSON.stringify(chat)))?.title).toBe("Trip");
    expect(parseSnapshot(new TextEncoder().encode("{not json"))).toBeNull();
  });
});

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

describe("Markdown", () => {
  it("renders chat formatting", () => {
    const out = html("# Title\n\nSome **bold** and *em* and `code`.\n\n- one\n- two\n\n```py\nprint(1)\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(out).toContain("<h1>Title</h1>");
    expect(out).toContain("<strong>bold</strong>");
    expect(out).toContain("<em>em</em>");
    expect(out).toContain("<code>code</code>");
    expect(out).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(out).toContain('<pre data-lang="py"><code>print(1)</code></pre>');
    expect(out).toContain("<th>a</th>");
    expect(out).toContain("<td>2</td>");
  });

  it("never emits markup from the text or unsafe link targets", () => {
    const out = html('<script>alert(1)</script> <img src=x onerror=alert(1)> [x](javascript:alert(1)) ![p](https://e.test/p.png) [ok](https://e.test/)');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).not.toContain("javascript:");
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain('href="https://e.test/"');
    expect(out).toContain('rel="nofollow noopener noreferrer"');
  });
});
