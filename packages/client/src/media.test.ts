import { describe, expect, it } from "vitest";
import {
  HermesClient, deviceKeyFromSeed, downloadPercent, fileMediaPath, hermesDownloadId, hermesTitleId, jobStreamPath, memoryStore,
  safeProviderUrl, srtToVtt, subtitleLang, trailerEmbedUrl,
} from "./index";

describe("media links", () => {
  it("parses download and title card links strictly", () => {
    expect(hermesDownloadId("hermes-download:m_0123456789")).toBe("m_0123456789");
    expect(hermesDownloadId("hermes-download:m_0123456789?x")).toBe("m_0123456789");
    expect(hermesDownloadId("hermes-download:../etc")).toBeNull();
    expect(hermesDownloadId("hermes-file:m_0123456789")).toBeNull();
    expect(hermesTitleId("hermes-title:w_abcdef0123")).toBe("w_abcdef0123");
    expect(hermesTitleId("hermes-title:w_ABCDEF0123")).toBeNull();
    expect(fileMediaPath("f_abc")).toBe("/hermes-cloud/files/f_abc");
    expect(jobStreamPath("m_0123456789")).toBe("/hermes-cloud/files/media/m_0123456789/stream");
  });
  it("progress, provider links and trailer embeds", () => {
    expect(downloadPercent({ state: "downloading", progress: { done: 50, total: 200 } })).toBe(25);
    expect(downloadPercent({ state: "downloading", progress: {} })).toBeNull();
    expect(downloadPercent({ state: "converting", progress: { convertPct: 40 } })).toBe(40);
    expect(safeProviderUrl("https://www.justwatch.com/us/search?q=x")).toBe("https://www.justwatch.com/us/search?q=x");
    expect(safeProviderUrl("javascript:alert(1)")).toBeNull();
    expect(safeProviderUrl("http://example.com")).toBeNull();
    expect(trailerEmbedUrl("_XrKhqC5rQQ")).toBe("https://www.youtube-nocookie.com/embed/_XrKhqC5rQQ?autoplay=1&rel=0");
    expect(trailerEmbedUrl("x\"><script>")).toBeNull();
  });
  it("mints a signed media URL once and reuses it until it nears expiry", async () => {
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${new URL(url).pathname} ${init?.body}`);
      return new Response(JSON.stringify({ url: "/m/tok.sig", expiresAt: new Date(Date.now() + 6 * 3600_000).toISOString() }), { status: 200 });
    }) as unknown as typeof fetch;
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store: memoryStore(), deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32)), device: { name: "t", platform: "web" }, fetch: fake });
    expect(await c.mediaUrl("/hermes-cloud/files/f_abc")).toBe("https://edge/m/tok.sig");
    expect(await c.mediaUrl("/hermes-cloud/files/f_abc")).toBe("https://edge/m/tok.sig");
    expect(calls).toEqual(['POST /u/edge/media-url {"path":"/hermes-cloud/files/f_abc"}']);
  });
});

describe("subtitles", () => {
  it("turns SRT into WebVTT and reads the language tag", () => {
    const vtt = srtToVtt("﻿1\r\n00:00:01,500 --> 00:00:03,000\r\nHello\r\n");
    expect(vtt).toBe("WEBVTT\n\n1\n00:00:01.500 --> 00:00:03.000\nHello\n");
    expect(srtToVtt("WEBVTT\n\nx")).toBe("WEBVTT\n\nx\n");
    expect(subtitleLang("Nosferatu.en.srt")).toBe("en");
    expect(subtitleLang("Nosferatu.srt")).toBeNull();
  });
});
