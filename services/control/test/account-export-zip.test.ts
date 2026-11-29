// The streaming zip writer behind "Download your data": no database needed.
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { repack, scrub, ZipOut } from "../src/services/account-export";

describe("account export zip", () => {
  it("writes deflated and stored entries, renames duplicates, and re-packs a nested zip under a prefix", async () => {
    const zip = new ZipOut();
    zip.add("account.json", strToU8('{"a":1}'));
    zip.add("files/photo.jpg", new Uint8Array([1, 2, 3]), true);
    zip.add("files/photo.jpg", new Uint8Array([4, 5]), true);
    const inner = zipSync({ "chats/2026-10-29-qa-s1.md": strToU8("# QA chat\n".repeat(5000)), "memory/memory.md": strToU8("# memory\n") });
    expect(await repack(zip, inner, "vixi/")).toBe(2);
    expect(await repack(zip, strToU8("not a zip"), "vixi/")).toBe(0);
    const out = unzipSync(new Uint8Array(zip.finish()));
    expect(Object.keys(out).sort()).toEqual(["account.json", "files/photo (2).jpg", "files/photo.jpg", "vixi/chats/2026-10-29-qa-s1.md", "vixi/memory/memory.md"]);
    expect([...out["files/photo (2).jpg"]!]).toEqual([4, 5]);
    expect(strFromU8(out["vixi/chats/2026-10-29-qa-s1.md"]!)).toBe("# QA chat\n".repeat(5000));
  });

  it("re-packs a zip larger than one push step", async () => {
    const big = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 2654435761) >>> 24); // poorly compressible
    const zip = new ZipOut();
    expect(await repack(zip, zipSync({ "files/big.bin": big, "x.txt": strToU8("x") }, { level: 0 }), "vixi/")).toBe(2);
    const out = unzipSync(new Uint8Array(zip.finish()));
    expect(out["vixi/files/big.bin"]!.length).toBe(big.length);
    expect(strFromU8(out["vixi/x.txt"]!)).toBe("x");
  });

  it("scrubs credential fields but keeps flags that merely mention them", () => {
    const out = scrub({
      user: { email: "a@b.c", hasPassword: true, emailVerified: false },
      settings: { privateMode: true, maxTokens: 4096, tokenBudget: 10 },
      secrets: [{ accessToken: "x", refresh_token: "y", passwordHash: "z", password: "p", clientSecret: "s", publicKey: "k", signature: "g", sig: "h", tokenHash: "t", apiKey: "a", vaultRef: "v" }],
    });
    expect(out).toEqual({
      user: { email: "a@b.c", hasPassword: true, emailVerified: false },
      settings: { privateMode: true, maxTokens: 4096, tokenBudget: 10 },
      secrets: [{}],
    });
  });
});
