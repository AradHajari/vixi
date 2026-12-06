import { describe, expect, it } from "vitest";
import { HermesApiError } from "@hermes/client";
import { adminAppsUrl, connectErrorAction, looksLikeAdminToken, shopInput } from "./shopify-connect";

describe("shopify connect helpers", () => {
  it("normalises every way people type a store address", () => {
    for (const v of ["acme", "ACME.myshopify.com", "https://acme.myshopify.com/admin", "acme.myshopify.com/", " acme "]) {
      expect(shopInput(v)).toEqual({ kind: "ok", shop: "acme.myshopify.com" });
    }
    expect(shopInput("")).toEqual({ kind: "empty" });
    expect(shopInput("   ")).toEqual({ kind: "empty" });
    expect(shopInput("admin.shopify.com/store/acme")).toEqual({ kind: "invalid" });
    expect(shopInput("acme.com")).toEqual({ kind: "invalid" });
  });
  it("deep-links to the store's app-development page", () => {
    expect(adminAppsUrl("acme.myshopify.com")).toBe("https://admin.shopify.com/store/acme/settings/apps/development");
  });
  it("falls back to the token path only when one-tap isn't configured", () => {
    expect(connectErrorAction(new HermesApiError(501, "not_configured", ""))).toBe("use_token");
    expect(connectErrorAction({ status: 400, code: "not_configured" })).toBe("use_token");
    expect(connectErrorAction(new HermesApiError(400, "invalid", "That store address did not answer."))).toBe("show");
    expect(connectErrorAction(new Error("boom"))).toBe("show");
  });
  it("recognises Admin API tokens (a hint, never a block)", () => {
    expect(looksLikeAdminToken("shpat_" + "a".repeat(32))).toBe(true);
    expect(looksLikeAdminToken(" shpat_" + "a".repeat(32) + "\n")).toBe(true);
    expect(looksLikeAdminToken("sk-ant-123")).toBe(false);
    expect(looksLikeAdminToken("shpat_short")).toBe(false);
  });
});
