// G-7: Resend transport (mocked fetch) and transport selection. No database needed.
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env";
import { HttpError } from "../src/lib/errors";
import { isReservedDomain, LogTransport, magicCodeEmail, makeEmailTransport, RESEND_URL, ResendTransport } from "../src/services/email";

const KEY = "re_test_0123456789abcdef";
const BASE = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x", JWT_SECRET: "test-jwt-secret-0123456789abcdef-xyz", EDGE_SHARED_SECRET: "test-edge-secret-0123", VAULT_MASTER_KEY: Buffer.alloc(32, 1).toString("base64"), HERMES_WEB_URL: "https://www.vixi.example" };

function capture() {
  const lines: string[] = [];
  const push = (o: object, m?: string) => { lines.push(JSON.stringify(o) + " " + (m ?? "")); };
  return { lines, log: { info: push as never, warn: push as never } };
}

function transport(f: (url: string, init: RequestInit) => Promise<Response>, timeoutMs?: number) {
  const c = capture();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const t = new ResendTransport({
    apiKey: KEY, from: "Vixi AI <noreply@vixi.example>", replyTo: "support@vixi.example", webUrl: "https://www.vixi.example/", log: c.log, timeoutMs,
    fetch: (async (u: RequestInfo | URL, init: RequestInit = {}) => { calls.push({ url: String(u), init }); return f(String(u), init); }) as typeof fetch,
  });
  return { t, calls, lines: c.lines };
}

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("ResendTransport", () => {
  it("POSTs the magic-code email with a Bearer key and logs the message id, never the key or code", async () => {
    const { t, calls, lines } = transport(async () => res(200, { id: "msg_123" }));
    await t.sendMagicCode("alex@gmail.com", "482913");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(RESEND_URL);
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ from: "Vixi AI <noreply@vixi.example>", to: ["alex@gmail.com"], reply_to: "support@vixi.example", subject: "Your Vixi AI sign-in code: 482913" });
    expect(body.text).toContain("482913");
    expect(body.text).toContain("https://www.vixi.example/signin");
    expect(body.html).toContain("482913");
    expect(body.html).toContain('href="https://www.vixi.example/signin"');
    const log = lines.join("\n");
    expect(log).toContain("msg_123");
    expect(log).toContain("ar***@gmail.com");
    expect(log).not.toContain(KEY);
    expect(log).not.toContain("482913");
    expect(log).not.toContain("alex@gmail.com");
  });

  it("maps a 4xx to a 502 upstream_error and logs Resend's error name", async () => {
    const { t, lines } = transport(async () => res(422, { statusCode: 422, name: "validation_error", message: "The from domain is not verified" }));
    const err = await t.sendMagicCode("alex@gmail.com", "111111").catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 502, code: "upstream_error" });
    expect(lines.join("\n")).toContain("validation_error");
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("maps 429 to a retry-later message", async () => {
    const { t } = transport(async () => res(429, { name: "rate_limit_exceeded" }));
    await expect(t.sendMagicCode("alex@gmail.com", "111111")).rejects.toMatchObject({ status: 502, message: expect.stringContaining("Too many") });
  });

  it("times out a hung request", async () => {
    const { t, lines } = transport((_u, init) => new Promise((_r, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    }), 50);
    const started = Date.now();
    await expect(t.sendMagicCode("alex@gmail.com", "111111")).rejects.toMatchObject({ status: 502, message: expect.stringContaining("timed out") });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(lines.join("\n")).toContain('"error":"timeout"');
  });

  it("maps network errors", async () => {
    const { t } = transport(async () => { throw new TypeError("fetch failed"); });
    await expect(t.sendMagicCode("alex@gmail.com", "111111")).rejects.toMatchObject({ status: 502, code: "upstream_error" });
  });

  it("skips reserved test domains without calling Resend", async () => {
    const { t, calls } = transport(async () => res(200, { id: "x" }));
    await t.sendMagicCode("e2e-admin@hermes.test", "111111");
    await t.sendMagicCode("user1@example.com", "111111");
    expect(calls).toHaveLength(0);
    expect(isReservedDomain("a@gmail.com")).toBe(false);
    expect(isReservedDomain("a@notexample.com")).toBe(false);
    expect(isReservedDomain("a@mail.example.org")).toBe(true);
  });
});

describe("makeEmailTransport", () => {
  it("uses Resend when RESEND_API_KEY is set, with the default from / reply-to", () => {
    const env = loadEnv({ ...BASE, RESEND_API_KEY: KEY });
    expect(env.EMAIL_FROM).toBe("Vixi AI <noreply@vixi.example>");
    expect(env.EMAIL_REPLY_TO).toBe("support@vixi.example");
    expect(makeEmailTransport(env, capture().log)).toBeInstanceOf(ResendTransport);
  });
  it("falls back to LogTransport without a key (empty string counts as unset)", () => {
    expect(makeEmailTransport(loadEnv(BASE), capture().log)).toBeInstanceOf(LogTransport);
    expect(makeEmailTransport(loadEnv({ ...BASE, RESEND_API_KEY: "" }), capture().log)).toBeInstanceOf(LogTransport);
  });
  it("rejects a malformed key at boot", () => {
    expect(() => loadEnv({ ...BASE, RESEND_API_KEY: "sk_wrong" })).toThrow(/RESEND_API_KEY/);
  });
  it("magicCodeEmail escapes the link and handles a trailing slash", () => {
    const m = magicCodeEmail("123456", "https://www.vixi.example/");
    expect(m.text).toContain("https://www.vixi.example/signin");
    expect(magicCodeEmail("123456", 'https://x.dev/"><script>').html).not.toContain("<script>");
  });
});
