import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { protocolToken, bearer, keyId, makeVerifier } from "../src/auth.ts";
import { makeOriginMatcher } from "../src/cors.ts";
import { DEFAULT_CORS, loadConfig } from "../src/config.ts";
import { RateLimiter } from "../src/ratelimit.ts";
import { JWT_KEYS, JWT_PUBLIC, SECRET, token } from "./helpers.ts";

describe("units", () => {
  it("parses bearer and websocket protocol tokens", () => {
    expect(bearer("Bearer abc")).toBe("abc");
    expect(bearer("Basic abc")).toBeNull();
    expect(protocolToken("bearer, tok123")).toEqual({ token: "tok123", select: "bearer" });
    expect(protocolToken("hermes.v1, bearer.tok456")).toEqual({ token: "tok456", select: "bearer.tok456" });
    expect(protocolToken("hermes.v1")).toBeNull();
  });
  it("matches CORS origin patterns", () => {
    // With CORS_ORIGINS unset no web origin is allowed (fail closed); installed apps' webviews still are.
    const m = makeOriginMatcher(DEFAULT_CORS);
    expect(m("https://vixi.example")).toBe(false);
    expect(m("https://app.vixi.example")).toBe(false);
    expect(m("https://app-staging.vixi.example")).toBe(false);
    const w = makeOriginMatcher(["https://vixi.example", "https://*.vixi.example"]);
    expect(w("https://vixi.example")).toBe(true);
    expect(w("https://app.vixi.example")).toBe(true);
    expect(w("https://evilvixi.example")).toBe(false);
    expect(w("https://vixi.example.evil.com")).toBe(false);
    expect(m("http://app.vixi.example")).toBe(false);
    expect(m("https://evilvixi.example")).toBe(false);
    expect(m("https://vixi.example.evil.com")).toBe(false);
    // QA-122: the legacy example.net hosts and arbitrary localhost ports are not allowed in production.
    expect(m("https://app.203-0-113-10.example.net")).toBe(false);
    expect(m("https://www.203-0-113-10.example.net")).toBe(false);
    expect(m("http://localhost:3000")).toBe(false);
    expect(m("http://localhost")).toBe(true); // Android webview
    expect(m("capacitor://localhost")).toBe(true);
    expect(m("https://evil.com/.203-0-113-10.example.net")).toBe(false);
    expect(m(undefined)).toBe(false);
  });
  it("allows localhost dev ports only in development, and an explicit list replaces the wildcard", () => {
    const base = { JWT_PUBLIC_KEYS: JWT_PUBLIC, CONTROL_URL: "http://c", EDGE_SHARED_SECRET: "y" };
    expect(makeOriginMatcher(loadConfig({ ...base, NODE_ENV: "development" }).corsOrigins)("http://localhost:3000")).toBe(true);
    expect(makeOriginMatcher(loadConfig({ ...base, NODE_ENV: "production" }).corsOrigins)("http://localhost:3000")).toBe(false);
    const prod = makeOriginMatcher(loadConfig({ ...base, NODE_ENV: "production", CORS_ORIGINS: "https://vixi.example,https://app.vixi.example" }).corsOrigins);
    expect(prod("https://app.vixi.example")).toBe(true);
    expect(prod("https://app-staging.vixi.example")).toBe(false);
  });
  it("token bucket refills", () => {
    const l = new RateLimiter(10, 2);
    expect(l.take("u", 0)).toBe(0);
    expect(l.take("u", 0)).toBe(0);
    expect(l.take("u", 0)).toBeGreaterThan(0);
    expect(l.take("u", 100)).toBe(0);
  });
  it("verifies EdDSA access tokens by kid and rejects HS256 tokens unconditionally", async () => {
    const edOnly = makeVerifier({ publicKeys: [JWT_PUBLIC] });
    expect(await edOnly(await token("u1", "d1"))).toMatchObject({ userId: "u1", deviceId: "d1" });
    expect(await edOnly(await token("u1", "d1", { alg: "HS256" }))).toBeNull();
    const other = generateKeyPairSync("ed25519");
    expect(await edOnly(await token("u1", "d1", { key: other.privateKey }))).toBeNull(); // right kid, wrong key
    expect(await edOnly(await token("u1", "d1", { key: other.privateKey, kid: "nope" }))).toBeNull();
    expect(await edOnly(await token("u1", "d1", { typ: "refresh" }))).toBeNull();
    const noExp = await new SignJWT({ did: "d1", typ: "access" }).setSubject("u1").setProtectedHeader({ alg: "EdDSA", kid: await keyId(JWT_KEYS.publicKey) }).sign(JWT_KEYS.privateKey);
    expect(await edOnly(noExp)).toBeNull(); // a token that never expires is not one control issues
    const cfg = loadConfig({ JWT_SECRET: SECRET, JWT_PUBLIC_KEYS: JWT_PUBLIC, CONTROL_URL: "http://c", EDGE_SHARED_SECRET: "y" });
    const v = makeVerifier({ publicKeys: cfg.jwtPublicKeys });
    expect(await v(await token("u1", "d1", { alg: "HS256" }))).toBeNull();
    expect(await v(await token("u1", "d1"))).toMatchObject({ userId: "u1" });
    expect(() => makeVerifier({ publicKeys: [] })).toThrow(/JWT_PUBLIC_KEYS/);
    expect(() => loadConfig({ JWT_PUBLIC_KEYS: "bm90LWEta2V5", CONTROL_URL: "http://c", EDGE_SHARED_SECRET: "y" }).jwtPublicKeys.map((k) => makeVerifier({ publicKeys: [k] }))).toThrow();
  });
  it("loads config with defaults and requires JWT_PUBLIC_KEYS", () => {
    expect(() => loadConfig({})).toThrow(/JWT_PUBLIC_KEYS/);
    expect(() => loadConfig({ JWT_SECRET: "x", CONTROL_URL: "http://c/", EDGE_SHARED_SECRET: "y" })).toThrow(/JWT_PUBLIC_KEYS/);
    const c = loadConfig({ JWT_PUBLIC_KEYS: JWT_PUBLIC, CONTROL_URL: "http://c/", EDGE_SHARED_SECRET: "y" });
    expect(c.controlUrl).toBe("http://c");
    expect(c.wakeHoldMs).toBe(45_000);
    expect(c.port).toBe(8080);
    expect(c.corsOrigins).toEqual(DEFAULT_CORS);
  });
});

describe("media url tokens", async () => {
  const { mediaKey, signMediaUrl, verifyMediaUrl } = await import("../src/media-url.ts");
  const key = mediaKey("secret-a");
  it("verifies its own tokens until they expire, for allowed paths only", () => {
    const tok = signMediaUrl(key, { u: "u1", d: "d1", p: "/hermes-cloud/files/f_abcdefghijklmnopqrst", e: 2000 });
    expect(verifyMediaUrl(key, tok, 1999)).toMatchObject({ u: "u1", d: "d1" });
    expect(verifyMediaUrl(key, tok, 2001)).toBeNull();
    expect(verifyMediaUrl(mediaKey("secret-b"), tok, 1999)).toBeNull();
    const bad = signMediaUrl(key, { u: "u1", d: "d1", p: "/api/sessions", e: 2000 });
    expect(verifyMediaUrl(key, bad, 1999)).toBeNull();
    expect(verifyMediaUrl(key, "nodot", 1)).toBeNull();
  });
});
