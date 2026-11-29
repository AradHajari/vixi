// QA-120..124 hardening: per-account login throttle, CORS allow-list, error envelope for framework errors, feedback body size.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { corsOriginAllowed } from "../src/app";
import { loadEnv } from "../src/env";
import { deviceInfo, makeApp, newKey, signup, TEST_SECRETS, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { LOGIN_FAIL_MAX: "4" } }); });
afterAll(async () => { await t?.close(); });

const login = (email: string, password: string, ip = "10.0.0.1") =>
  t.app.inject({ method: "POST", url: "/v1/auth/login", remoteAddress: ip, payload: { email, password, device: deviceInfo(newKey()) } });

describe("QA-121 per-account login throttle", () => {
  it("stops password guessing on one account even from many IPs, and a correct password does not bypass it", async () => {
    const u = await signup(t);
    for (let i = 0; i < 4; i++) expect((await login(u.email, "wrong password " + i, `10.1.0.${i}`)).statusCode).toBe(401);
    const blocked = await login(u.email, "wrong again", "10.1.1.1");
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe("rate_limited");
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect((await login(u.email, "correct horse battery", "10.1.2.2")).statusCode).toBe(429);
  });

  it("does not touch other accounts and counts unknown addresses too (no enumeration)", async () => {
    const a = await signup(t);
    const b = await signup(t);
    for (let i = 0; i < 4; i++) await login(a.email, "nope" + i);
    expect((await login(a.email, "correct horse battery")).statusCode).toBe(429);
    expect((await login(b.email, "correct horse battery")).statusCode).toBe(200);
    const ghost = "ghost-" + a.email;
    for (let i = 0; i < 4; i++) expect((await login(ghost, "x" + i)).statusCode).toBe(401);
    expect((await login(ghost, "x")).statusCode).toBe(429);
  });

  it("a successful sign-in resets the counter", async () => {
    const u = await signup(t);
    for (let i = 0; i < 3; i++) await login(u.email, "bad" + i);
    expect((await login(u.email, "correct horse battery")).statusCode).toBe(200);
    for (let i = 0; i < 3; i++) expect((await login(u.email, "bad" + i)).statusCode).toBe(401);
  });
});

describe("QA-122 CORS allow-list", () => {
  const prod = loadEnv({ DATABASE_URL: "x", REDIS_URL: "x", ...TEST_SECRETS, CORS_ORIGINS: "https://vixi.example,https://app.vixi.example", CORS_ORIGIN_SUFFIXES: "" });
  const dflt = loadEnv({ DATABASE_URL: "x", REDIS_URL: "x", ...TEST_SECRETS });
  it("refuses the legacy example.net hosts everywhere", () => {
    expect(corsOriginAllowed(dflt, "https://x.203-0-113-10.example.net")).toBe(false);
    expect(corsOriginAllowed(dflt, "https://app.vixi.example")).toBe(true);
  });
  it("an exact list does not accept the other environment", () => {
    expect(corsOriginAllowed(prod, "https://app.vixi.example")).toBe(true);
    expect(corsOriginAllowed(prod, "https://app-staging.vixi.example")).toBe(false);
    expect(corsOriginAllowed(prod, "capacitor://localhost")).toBe(true);
    expect(corsOriginAllowed(prod, "http://localhost:3000")).toBe(false);
  });
});

describe("QA-124 framework errors use the API envelope", () => {
  it("over-long path param is a 414 envelope that does not echo the input", async () => {
    const long = "a".repeat(600);
    const r = await t.app.inject({ method: "GET", url: `/v1/todos/${long}` });
    expect(r.statusCode).toBe(414);
    const body = r.json();
    expect(body).toEqual({ error: { code: "invalid", message: expect.any(String) } });
    expect(r.body).not.toContain("aaaa");
    expect(body.statusCode).toBeUndefined();
  });
});

describe("QA-120 feedback body size", () => {
  it("rejects a body over the screenshot cap plus slack with 413 before parsing", async () => {
    const r = await t.app.inject({ method: "POST", url: "/v1/feedback", headers: { "content-type": "application/json" }, payload: JSON.stringify({ id: "abcdef12", note: "x", env: {}, pad: "a".repeat(2_300_000) }) });
    expect(r.statusCode).toBe(413);
  });
  it("refuses an env object with many keys", async () => {
    const env: Record<string, string> = {};
    for (let i = 0; i < 200; i++) env["k" + i] = "v";
    const r = await t.app.inject({ method: "POST", url: "/v1/feedback", payload: { id: "abcdef13", note: "x", env } });
    expect(r.statusCode).toBe(400);
  });
});
