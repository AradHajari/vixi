import { describe, expect, it } from "vitest";
import { newNonce, parseDeepLink, quickAskPath } from "./deeplink";

describe("parseDeepLink", () => {
  it("recognises the sign-in return on both schemes", () => {
    expect(parseDeepLink("tavix://auth/callback?exchange=abc")).toEqual({ kind: "auth", url: "tavix://auth/callback?exchange=abc" });
    expect(parseDeepLink("vixi://auth/callback?error=nope")?.kind).toBe("auth");
  });
  it("ignores an auth link that carries neither exchange nor error", () => {
    expect(parseDeepLink("tavix://auth/callback")).toBeNull();
    expect(parseDeepLink("tavix://auth/other?exchange=x")).toBeNull();
  });
  it("maps screens to router paths", () => {
    expect(parseDeepLink("tavix://connections")).toEqual({ kind: "path", path: "/app/connections" });
    expect(parseDeepLink("vixi://devices")).toEqual({ kind: "path", path: "/app/devices" });
    expect(parseDeepLink("tavix://settings")).toEqual({ kind: "path", path: "/app/settings" });
    expect(parseDeepLink("vixi://calendar")).toEqual({ kind: "path", path: "/app/calendar" });
    expect(parseDeepLink("vixi://automations")).toEqual({ kind: "path", path: "/app/automations" });
    expect(parseDeepLink("vixi://w/ws_abc-1")).toEqual({ kind: "path", path: "/app/w/ws_abc-1" });
    expect(parseDeepLink("vixi://workspace/ws_abc")).toEqual({ kind: "path", path: "/app/w/ws_abc" });
    expect(parseDeepLink("vixi:///w/ws_abc")).toEqual({ kind: "path", path: "/app/w/ws_abc" });
    expect(parseDeepLink("vixi://w/a%2F..%2Fb")).toEqual({ kind: "path", path: "/app" });
  });
  it("only pre-fills chat text: never a send flag or nonce", () => {
    const l = parseDeepLink("tavix://chat?q=hello&send=1&qn=abcdefghijklmnopqrstuvwx&session=ab-1");
    expect(l).toEqual({ kind: "path", path: "/app?q=hello&s=ab-1" });
    expect(parseDeepLink("tavix://chat?session=../../x")).toEqual({ kind: "path", path: "/app" });
  });
  it("drops foreign schemes, unknown names and oversized links", () => {
    for (const bad of ["https://tavix.dev", "javascript:alert(1)", "tavix://evil", "nonsense", ""]) expect(parseDeepLink(bad)).toBeNull();
    expect(parseDeepLink(`tavix://chat?q=${"a".repeat(9000)}`)).toBeNull();
  });
});

describe("quick ask", () => {
  it("builds the send URL with the nonce", () => {
    const p = quickAskPath("hi there", "N".repeat(24));
    expect(p).toBe(`/app?q=hi+there&send=1&qn=${"N".repeat(24)}`);
  });
  it("makes long url-safe nonces that differ", () => {
    const a = newNonce(), b = newNonce();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(24);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
