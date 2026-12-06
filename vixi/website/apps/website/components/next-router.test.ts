import { describe, expect, it } from "vitest";
import { navCheck, shallowHref } from "./next-router";

const at = (href: string) => { const u = new URL(href); return { href: u.href, origin: u.origin, pathname: u.pathname }; };

describe("shallowHref (chat switches without a server round trip)", () => {
  it("is shallow for a query-only change on the chat page", () => {
    expect(shallowHref("/app?s=abc", at("https://tavix.dev/app"))).toBe(true);
    expect(shallowHref("/app?s=b&helper=r1", at("https://tavix.dev/app?s=a"))).toBe(true);
    expect(shallowHref("/app", at("https://tavix.dev/app?s=a"))).toBe(true);
  });
  it("goes through Next for any other page, another origin or from another page", () => {
    expect(shallowHref("/app/settings", at("https://tavix.dev/app?s=a"))).toBe(false);
    expect(shallowHref("/app?s=a", at("https://tavix.dev/app/settings"))).toBe(false);
    expect(shallowHref("https://evil.example/app?s=a", at("https://tavix.dev/app"))).toBe(false);
    expect(shallowHref("/files?x=1", at("https://tavix.dev/files"))).toBe(false);
    expect(shallowHref("/app?s=a", undefined)).toBe(false);
  });
});

describe("navCheck (a move to another page needs the server)", () => {
  it("goes at once when online with the live link up", () => { expect(navCheck(true, false)).toBe("go"); });
  it("does not start when the device is offline, whatever the link says", () => {
    expect(navCheck(false, false)).toBe("stop");
    expect(navCheck(false, true)).toBe("stop");
  });
  it("asks the server first when the browser says online but the live link is down", () => { expect(navCheck(true, true)).toBe("ask"); });
});
