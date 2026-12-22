import { describe, expect, it } from "vite-plus/test";

import type { ExplainCandidate, ExplainSeed } from "../core/retrieval.ts";
import { groupByDay, relativeTime } from "./format.ts";
import { usedVectors } from "./recall/RecallDock.tsx";
import { scoreSegments } from "./scores.ts";
import { createHttpClient, parseSseChunk, TOKEN_HEADER } from "./standalone/httpClient.ts";
import { takeToken, TOKEN_STORAGE_KEY } from "./standalone/token.ts";
import { bucketTimes, isValidAt } from "./timeline.ts";
import { matchesFilters } from "./views/ListView.tsx";

const scores = (overrides: Partial<ExplainCandidate["scores"]>): ExplainCandidate["scores"] => {
  const base = {
    bm25Rank: 1,
    trigramRank: null,
    vectorRank: 1,
    rel: 0,
    relNorm: 0.8,
    ppr: 0,
    pprNorm: 0.5,
    weight: 0.6,
    scope: 0.7,
    ...overrides,
  };
  const final = (0.6 * base.relNorm + 0.4 * base.pprNorm) * (0.5 + 0.5 * base.weight) * base.scope;
  return { ...base, final, ...overrides };
};

describe("scoreSegments", () => {
  it("adds up to the final score and splits relevance by RRF contribution", () => {
    const input = scores({});
    const parts = scoreSegments(input);
    expect(parts.bm25 + parts.vector + parts.ppr + parts.weight).toBeCloseTo(input.final, 10);
    expect(parts.bm25).toBeCloseTo(parts.vector, 10);
    const full = (0.6 * 0.8 + 0.4 * 0.5) * (0.5 + 0.5 * 0.6);
    expect(parts.scopeLoss).toBeCloseTo(full * 0.3, 10);
  });

  it("credits relevance to BM25 when no rank list contributed and drops it all out of scope", () => {
    const parts = scoreSegments(scores({ bm25Rank: null, vectorRank: null }));
    expect(parts.vector).toBe(0);
    expect(parts.bm25).toBeGreaterThan(0);
    const outOfScope = scoreSegments(scores({ scope: 0 }));
    expect(outOfScope.bm25 + outOfScope.vector + outOfScope.ppr + outOfScope.weight).toBe(0);
    expect(outOfScope.scopeLoss).toBeGreaterThan(0);
  });
});

describe("timeline", () => {
  it("treats validFrom as inclusive and validTo as exclusive", () => {
    const memory = { validFrom: 100, validTo: 200 };
    expect(isValidAt(memory, 99)).toBe(false);
    expect(isValidAt(memory, 100)).toBe(true);
    expect(isValidAt(memory, 199)).toBe(true);
    expect(isValidAt(memory, 200)).toBe(false);
    expect(isValidAt({ validFrom: 100, validTo: null }, 10 ** 12)).toBe(true);
  });

  it("buckets times across [min, until] with the max in the last bucket", () => {
    const buckets = bucketTimes([0, 0, 60_000, 120_000], 4, 240_000);
    expect(buckets).toMatchObject({
      start: 0,
      end: 240_000,
      size: 60_000,
      counts: [2, 1, 1, 0],
      max: 2,
    });
    expect(bucketTimes([5_000], 3)?.counts).toEqual([1, 0, 0]);
    expect(bucketTimes([], 3)).toBeNull();
  });
});

describe("matchesFilters", () => {
  const memory = { scope: "personal", weight: 0.5, validFrom: 100, validTo: 200 };
  const all = { scopes: null, minWeight: 0, asOf: null };

  it("applies scope, strength and point in time together", () => {
    expect(matchesFilters(memory, all)).toBe(true);
    expect(matchesFilters(memory, { ...all, scopes: new Set(["repo:x"]) })).toBe(false);
    expect(matchesFilters(memory, { ...all, minWeight: 0.6 })).toBe(false);
    expect(matchesFilters(memory, { ...all, asOf: 150 })).toBe(true);
    expect(matchesFilters(memory, { ...all, asOf: 200 })).toBe(false);
  });
});

describe("usedVectors", () => {
  it("is false only when no result carries a vector rank", () => {
    const seed = (ranks: ExplainSeed["ranks"]): ExplainSeed => ({
      id: "m1",
      type: "memory",
      label: "",
      ranks,
      rrf: 0,
    });
    expect(usedVectors({ seeds: [seed({ bm25: 1 })], candidates: [] })).toBe(false);
    expect(usedVectors({ seeds: [seed({ vector: 1 })], candidates: [] })).toBe(true);
  });
});

describe("format", () => {
  it("formats relative times in coarse steps", () => {
    const now = Date.UTC(2026, 0, 10);
    expect(relativeTime(now - 10_000, now, "en")).toBe("now");
    expect(relativeTime(now - 2 * 60_000, now, "en")).toBe("2 min. ago");
    expect(relativeTime(now - 3 * 3_600_000, now, "en")).toBe("3 hr. ago");
    expect(relativeTime(now - 86_400_000, now, "en")).toBe("yesterday");
  });

  it("groups consecutive entries by local day", () => {
    const day = new Date(2026, 0, 10, 12).getTime();
    const groups = groupByDay([{ at: day }, { at: day - 3_600_000 }, { at: day - 86_400_000 }]);
    expect(groups.map((group) => group.entries.length)).toEqual([2, 1]);
  });
});

describe("standalone token", () => {
  it("moves a hash token into session storage and clears the hash", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    let cleared = 0;
    const clearHash = () => {
      cleared += 1;
    };
    expect(takeToken({ hash: "#token=abc123", storage, clearHash })).toBe("abc123");
    expect(store.get(TOKEN_STORAGE_KEY)).toBe("abc123");
    expect(cleared).toBe(1);
    expect(takeToken({ hash: "", storage, clearHash })).toBe("abc123");
    expect(cleared).toBe(1);
    expect(
      takeToken({
        hash: "#token=",
        storage: { getItem: () => null, setItem: () => {} },
        clearHash,
      }),
    ).toBeNull();
  });
});

describe("http client", () => {
  it("posts positional args with the token header and unwraps the value", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ ok: true, value: { status: "created" } }), {
        status: 200,
      });
    };
    const client = createHttpClient({
      token: "tok",
      baseUrl: "http://127.0.0.1:4321",
      fetch: fakeFetch as typeof fetch,
    });
    await expect(client.correct("m1", "new text")).resolves.toEqual({ status: "created" });
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/correct");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(new Headers(calls[0]?.init?.headers).get(TOKEN_HEADER)).toBe("tok");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ args: ["m1", "new text"] });
  });

  it("throws the server's error message", async () => {
    const fakeFetch = async () =>
      new Response(JSON.stringify({ ok: false, error: "nope" }), { status: 400 });
    const client = createHttpClient({ token: "tok", fetch: fakeFetch as typeof fetch });
    await expect(client.graph()).rejects.toThrow("nope");
  });

  it("parses SSE change events across chunk boundaries and ignores pings", () => {
    const first = parseSseChunk(': ping\n\nevent: change\ndata: {"revision":1}\n\nevent: cha');
    expect(first.events).toEqual(["change"]);
    const second = parseSseChunk(`${first.rest}nge\ndata: {}\n\n`);
    expect(second.events).toEqual(["change"]);
    expect(second.rest).toBe("");
  });
});
