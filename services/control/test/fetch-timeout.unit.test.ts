// BE-08 unit test: withDefaultTimeout aborts hung fetches within the configured timeout and preserves caller signals.
import { describe, expect, it } from "vitest";
import { withDefaultTimeout } from "../src/lib/fetch-timeout";

describe("BE-08 withDefaultTimeout", () => {
  it("aborts a never-resolving upstream fetch within the configured timeout", async () => {
    const hangingFetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal;
        if (!sig) return;
        if (sig.aborted) return reject(sig.reason);
        sig.addEventListener("abort", () => reject(sig.reason), { once: true });
      })) as typeof fetch;

    const wrapped = withDefaultTimeout(hangingFetch, 50);
    const start = Date.now();
    await expect(wrapped("https://example.test/hang")).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("preserves an explicit caller AbortSignal without overriding it", async () => {
    let seenSignal: AbortSignal | null | undefined;
    const spyFetch = (async (_input: unknown, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const wrapped = withDefaultTimeout(spyFetch, 50);
    const ac = new AbortController();
    const res = await wrapped("https://example.test/ok", { signal: ac.signal });
    expect(res.status).toBe(200);
    expect(seenSignal).toBe(ac.signal);
  });
});
