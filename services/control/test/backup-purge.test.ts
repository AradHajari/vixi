import { describe, expect, it } from "vitest";
import { purgeUserBackups } from "../src/services/backup-purge";

const C = { endpoint: "https://acct.r2.example.com/", bucket: "b", accessKeyId: "AK", secretAccessKey: "SK" };
const ID = "0f0f0f0f-aaaa-bbbb-cccc-111122223333";

describe("purgeUserBackups", () => {
  it("lists the account prefix page by page, deletes every object signed, and nothing else", async () => {
    const seen: Array<{ m: string; url: string; auth: string }> = [];
    const f = (async (url: string, init?: RequestInit) => {
      seen.push({ m: init?.method ?? "GET", url, auth: String((init?.headers as Record<string, string>).authorization) });
      if (!init?.method && !url.includes("continuation-token")) return new Response(`<R><IsTruncated>true</IsTruncated><NextContinuationToken>tok1</NextContinuationToken><Contents><Key>users/${ID}/a</Key></Contents></R>`);
      if (!init?.method) return new Response(`<R><IsTruncated>false</IsTruncated><Contents><Key>users/${ID}/b&amp;c</Key></Contents></R>`);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    expect(await purgeUserBackups(C, ID, f, () => new Date("2026-11-09T12:00:00Z"))).toBe(2);
    expect(seen.filter((x) => x.m === "DELETE").map((x) => new URL(x.url).pathname)).toEqual([`/b/users/${ID}/a`, `/b/users/${ID}/b%26c`]);
    expect(seen[0]!.url).toContain(`prefix=users%2F${ID}%2F`);
    expect(seen.every((x) => x.auth.startsWith("AWS4-HMAC-SHA256 Credential=AK/20261109/auto/s3/aws4_request"))).toBe(true);
  });
  it("refuses a key outside the account's prefix, a bad id, and surfaces S3 errors", async () => {
    const out = (async () => new Response("<R><Contents><Key>users/someone-else/x</Key></Contents></R>")) as unknown as typeof fetch;
    await expect(purgeUserBackups(C, ID, out)).rejects.toThrow(/outside/);
    await expect(purgeUserBackups(C, "../x", out)).rejects.toThrow(/bad instance id/);
    const down = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    await expect(purgeUserBackups(C, ID, down)).rejects.toThrow(/503/);
  });
});
