// QA-026/027: one SSRF guard for automation monitors and SSO fetches (DNS-first, redirects re-checked, body capped).
import { describe, expect, it, vi } from "vitest";

const table: Record<string, string[]> = {
  "localtest.me": ["127.0.0.1"], "rebind.example.com": ["10.0.0.5"], "mixed.example.com": ["93.184.216.34", "169.254.169.254"],
  "good.example.com": ["93.184.216.34"], "cgnat.example.com": ["100.64.1.1"], "v6.example.com": ["::ffff:127.0.0.1"],
};
vi.mock("node:dns", () => ({ promises: { lookup: async (h: string) => { if (!table[h]) throw new Error("ENOTFOUND"); return table[h]!.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })); } } }));

import { assertSafeTarget, safeFetch, UnsafeUrlError } from "../src/lib/safe-fetch";

const ctxWith = (f: (url: string, init: RequestInit) => Promise<Response>) => ({ fetch: f, env: {} }) as never;
const reject = (u: string, o = {}) => expect(assertSafeTarget(u, { allowHttp: true, ...o })).rejects.toBeInstanceOf(UnsafeUrlError);

describe("safe-fetch target guard", () => {
  it("rejects loopback via DNS, mapped IPv6, docker names, private/CGNAT/link-local literals", async () => {
    await reject("http://localtest.me/version");
    await reject("http://[::ffff:127.0.0.1]/");
    await reject("http://v6.example.com/");
    await reject("http://hermes-control:3000/version");
    await reject("http://localhost/");
    await reject("http://redis.internal/");
    await reject("http://10.1.2.3/");
    await reject("http://100.64.0.1/");
    await reject("http://169.254.169.254/latest/meta-data");
    await reject("http://rebind.example.com/");
    await reject("http://cgnat.example.com/");
    await reject("http://mixed.example.com/");
    await reject("http://nope.invalid-host.example/");
    await reject("ftp://good.example.com/");
    await reject("http://user:pw@good.example.com/");
    await reject("http://good.example.com/", { allowHttp: false });
  });
  it("accepts public hosts", async () => {
    await expect(assertSafeTarget("https://good.example.com/x")).resolves.toBeInstanceOf(URL);
  });
});

describe("safeFetch", () => {
  it("never calls fetch for a private target", async () => {
    const f = vi.fn(async () => new Response("secret"));
    await expect(safeFetch(ctxWith(f), "http://localtest.me/version", {}, { allowHttp: true })).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(f).not.toHaveBeenCalled();
  });
  it("re-checks every redirect hop", async () => {
    const f = vi.fn(async (url: string) => url.startsWith("https://good.example.com") ? new Response(null, { status: 302, headers: { location: "http://hermes-control:3000/version" } }) : new Response("own version"));
    await expect(safeFetch(ctxWith(f), "https://good.example.com/a", {}, { allowHttp: true })).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: "manual" });
  });
  it("follows safe redirects, caps redirects and body size", async () => {
    const ok = vi.fn(async (url: string) => url.endsWith("/a") ? new Response(null, { status: 301, headers: { location: "/b" } }) : new Response("x".repeat(5000)));
    const r = await safeFetch(ctxWith(ok), "https://good.example.com/a", {}, { maxBytes: 100 });
    expect(r.text.length).toBe(100);
    expect(r.url).toBe("https://good.example.com/b");
    const loop = async () => new Response(null, { status: 302, headers: { location: "/a" } });
    await expect(safeFetch(ctxWith(loop), "https://good.example.com/a", {}, { maxRedirects: 3 })).rejects.toThrow(/redirects/);
  });
  it("allows http loopback only with the tests-only flag", async () => {
    const f = async () => new Response("{}");
    await expect(safeFetch(ctxWith(f), "http://127.0.0.1:9/x", {}, { allowLoopback: true })).resolves.toMatchObject({ ok: true });
    await expect(safeFetch(ctxWith(f), "http://127.0.0.1:9/x", {}, {})).rejects.toBeInstanceOf(UnsafeUrlError);
  });
});
