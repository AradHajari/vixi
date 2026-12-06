import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { siteCsp } from "./csp";
import { proxy } from "@/proxy";

const parse = (c: string) => Object.fromEntries(c.split("; ").map((x) => { const [k, ...v] = x.split(" "); return [k, v]; }));

describe("site CSP (QA item 125)", () => {
  it("allows scripts only from our own origin and talks only to us and the runtime API/edge", () => {
    const d = parse(siteCsp({ apiUrl: "https://api.example.com/x", edgeUrl: "https://edge.example.com" }));
    expect(d["default-src"]).toEqual(["'self'"]);
    expect(d["script-src"]).toEqual(["'self'", "'unsafe-inline'"]);
    expect(d["connect-src"]).toEqual(["'self'", "https://api.example.com", "https://edge.example.com", "wss://edge.example.com"]);
    expect(d["img-src"]).not.toContain("https:");
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
  });

  it("is set by the proxy on marketing pages, while /app keeps its nonce policy", () => {
    for (const path of ["/", "/pricing", "/fr/about", "/signin"]) {
      const res = proxy(new NextRequest(`https://tavix.dev${path}`, { headers: { "accept-language": "en" } }));
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp, path).toMatch(/^default-src 'self'; script-src 'self' 'unsafe-inline';/);
    }
    const app = proxy(new NextRequest("https://tavix.dev/app")).headers.get("content-security-policy") ?? "";
    expect(app).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  });
});
