import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDownloadSizeCache, downloadSizes, formatSize } from "./download-sizes";

const files = { mac: "/files/vixi-ai-mac.zip", android: "/files/vixi-ai.apk" };

describe("download sizes", () => {
  beforeEach(() => clearDownloadSizeCache());

  it("reads Content-Length with a HEAD per file and caches it", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      new Response(null, { status: 200, headers: { "content-length": String(url).endsWith(".zip") ? "119885787" : "23666335" } }));
    const sizes = await downloadSizes("https://tavix.dev/", files, { fetchImpl: fetchImpl as typeof fetch });
    expect(sizes).toEqual({ mac: 119885787, android: 23666335 });
    expect(fetchImpl).toHaveBeenCalledWith("https://tavix.dev/files/vixi-ai-mac.zip", expect.objectContaining({ method: "HEAD" }));
    await downloadSizes("https://tavix.dev", files, { fetchImpl: fetchImpl as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("hides the size when the file is missing or the request fails, and retries later", async () => {
    let t = 0;
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith(".zip")) throw new Error("down");
      return new Response(null, { status: 404 });
    });
    expect(await downloadSizes("https://x.test", files, { fetchImpl: fetchImpl as typeof fetch, now: () => t })).toEqual({ mac: null, android: null });
    t = 61_000;
    await downloadSizes("https://x.test", files, { fetchImpl: fetchImpl as typeof fetch, now: () => t });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("asks once per file for concurrent first views and stays bounded across many hosts", async () => {
    let resolve!: () => void;
    const gate = new Promise<void>((r) => { resolve = r; });
    const fetchImpl = vi.fn(async () => { await gate; return new Response(null, { status: 200, headers: { "content-length": "5" } }); });
    const a = downloadSizes("https://tavix.dev", files, { fetchImpl: fetchImpl as typeof fetch });
    const b = downloadSizes("https://tavix.dev", files, { fetchImpl: fetchImpl as typeof fetch });
    resolve();
    expect(await a).toEqual({ mac: 5, android: 5 });
    expect(await b).toEqual({ mac: 5, android: 5 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const many = vi.fn(async () => { throw new Error("nxdomain"); });
    for (let i = 0; i < 100; i++) await downloadSizes(`https://h${i}.tavix.dev`, files, { fetchImpl: many as typeof fetch, now: () => 0 });
    expect(many).toHaveBeenCalledTimes(200);
    // The first host's entries were evicted, so it is asked again even inside the failure TTL.
    await downloadSizes("https://h0.tavix.dev", files, { fetchImpl: many as typeof fetch, now: () => 0 });
    expect(many).toHaveBeenCalledTimes(202);
  });

  it("formats decimal megabytes in the page's language", () => {
    expect(formatSize(119885787, "en")).toBe("120 MB");
    expect(formatSize(4_250_000, "en")).toBe("4.3 MB");
    expect(formatSize(119885787, "de")).toMatch(/^120\sMB$/);
    expect(formatSize(null, "en")).toBeNull();
  });
});
