import { describe, expect, it } from "vitest";
import { randomSlug, randomToken, safeEqual, seal, sha256Hex, unseal } from "@/lib/crypto";
import { isValidSlug } from "@/lib/agent-url";

describe("crypto", () => {
  it("seals and unseals with the same AAD", () => {
    const sealed = seal("sk-secret", "user-1");
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain("sk-secret");
    expect(unseal(sealed, "user-1")).toBe("sk-secret");
  });

  it("refuses a different AAD or a tampered ciphertext", () => {
    const sealed = seal("sk-secret", "user-1");
    expect(() => unseal(sealed, "user-2")).toThrow("unable to authenticate");
    const parts = sealed.split(".");
    const ct = Buffer.from(parts[3] ?? "", "base64url");
    ct[0] = (ct[0] ?? 0) ^ 1;
    parts[3] = ct.toString("base64url");
    expect(() => unseal(parts.join("."), "user-1")).toThrow("unable to authenticate");
  });

  it("uses a fresh IV per seal", () => {
    expect(seal("x")).not.toBe(seal("x"));
  });

  it("makes prefixed tokens, slugs and hashes", () => {
    const t = randomToken("vxi_");
    expect(t).toMatch(/^vxi_[A-Za-z0-9_-]{40,}$/);
    expect(sha256Hex("a")).toHaveLength(64);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    const slugs = new Set(Array.from({ length: 500 }, randomSlug));
    expect(slugs.size).toBe(500);
    for (const s of slugs) {
      expect(s).toMatch(/^[a-z][a-z0-9]{9}$/);
      expect(isValidSlug(s)).toBe(true);
    }
  });
});
