import { describe, expect, it } from "vitest";
import { DEFAULT_SOCIAL_PROVIDERS, isSocialProvider, siteHostFromInput, siteSuggestions, socialProvidersFor } from "./social-login.ts";

describe("socialProvidersFor", () => {
  it("knows the delivery and rideshare sites", () => {
    expect(socialProvidersFor("instacart.com")).toEqual(["google", "apple", "facebook"]);
    expect(socialProvidersFor("https://www.ubereats.com/login")).toEqual(["google", "apple", "facebook"]);
    expect(socialProvidersFor("auth.uber.com")).toEqual(["google", "apple", "facebook"]);
  });
  it("offers Google and Apple for an unknown site", () => {
    expect(socialProvidersFor("example-shop.test")).toEqual([...DEFAULT_SOCIAL_PROVIDERS]);
    expect(socialProvidersFor("https://shop.example.org")).toEqual(["google", "apple"]);
  });
  it("offers Google and Apple on every site, Amazon included, and nothing for an empty host", () => {
    expect(socialProvidersFor("www.amazon.com")).toEqual(["google", "apple"]);
    expect(socialProvidersFor("zoom.us")).toEqual(["google", "apple", "facebook", "microsoft"]);
    expect(socialProvidersFor("")).toEqual([]);
    expect(socialProvidersFor(null)).toEqual([]);
  });
  it("returns a copy, never the map's own array", () => {
    socialProvidersFor("instacart.com").push("microsoft");
    expect(socialProvidersFor("instacart.com")).toEqual(["google", "apple", "facebook"]);
  });
  it("validates provider ids", () => {
    expect(isSocialProvider("google")).toBe(true);
    expect(isSocialProvider("github")).toBe(false);
  });
});

describe("site input on the Connections card", () => {
  it("normalises a typed site to its host", () => {
    expect(siteHostFromInput("https://www.Instacart.com/login?x=1")).toBe("instacart.com");
    expect(siteHostFromInput("  uber.com ")).toBe("uber.com");
    expect(siteHostFromInput("shop.example.co.uk/path")).toBe("shop.example.co.uk");
  });
  it("rejects what is not a website", () => {
    for (const bad of ["", "instacart", "not a site", "http://", "javascript:alert(1)"]) expect(siteHostFromInput(bad)).toBe("");
  });
  it("suggests known sites by prefix first, then substring", () => {
    expect(siteSuggestions("uber")).toEqual(["uber.com", "ubereats.com"]);
    expect(siteSuggestions("https://www.insta")).toEqual(["instacart.com"]);
    expect(siteSuggestions("")).toHaveLength(6);
    expect(siteSuggestions("zzzz")).toEqual([]);
  });
});
