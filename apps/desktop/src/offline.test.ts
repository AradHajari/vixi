import { describe, expect, it, vi } from "vitest";
import { makeProbe, retryDelay } from "./offline";

describe("makeProbe", () => {
  it("is true when the API answers, even with a client error", async () => {
    expect(await makeProbe("https://api.example", (async () => new Response("{}", { status: 200 })) as typeof fetch)()).toBe(true);
    expect(await makeProbe("https://api.example", (async () => new Response("", { status: 404 })) as typeof fetch)()).toBe(true);
  });
  it("is false on a server error or a network failure", async () => {
    expect(await makeProbe("https://api.example", (async () => new Response("", { status: 502 })) as typeof fetch)()).toBe(false);
    expect(await makeProbe("https://api.example", (async () => { throw new TypeError("Load failed"); }) as typeof fetch)()).toBe(false);
  });
  it("gives up after the timeout", async () => {
    vi.useFakeTimers();
    const f = ((_: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))))) as typeof fetch;
    const p = makeProbe("https://api.example", f, 100)();
    await vi.advanceTimersByTimeAsync(101);
    expect(await p).toBe(false);
    vi.useRealTimers();
  });
});

describe("retryDelay", () => {
  it("re-probes on its own, 5 s doubling to a 60 s cap", () => {
    expect([0, 1, 2, 3, 4, 10].map(retryDelay)).toEqual([5000, 10000, 20000, 40000, 60000, 60000]);
  });
});
