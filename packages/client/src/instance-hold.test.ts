import { describe, expect, it } from "vitest";
import { HermesClient, HermesApiError, INSTANCE_UNAVAILABLE, parseRetryAfter } from "./index";

const busy = () => new Response(JSON.stringify({ error: { code: "instance_unavailable", message: "Vixi AI is busy right now." } }), { status: 429, headers: { "retry-after": "30", "content-type": "application/json" } });
function mk(f: typeof fetch) {
  return new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", fetch: f, store: { get: async () => null, set: async () => {}, delete: async () => {} } as never, deviceKey: async () => ({}) as never, device: { name: "t", platform: "web" } });
}

describe("QA-084: instance polling backs off while queued", () => {
  it("parses Retry-After seconds and dates", () => {
    expect(parseRetryAfter("30")).toBe(30_000);
    expect(parseRetryAfter("Wed, 21 Oct 2015 07:28:30 GMT", Date.parse("Wed, 21 Oct 2015 07:28:00 GMT"))).toBe(30_000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
  it("a 429 instance_unavailable carries retryAfterMs and holds further reads without a request", async () => {
    let calls = 0;
    const c = mk((async () => { calls++; return busy(); }) as typeof fetch);
    const e = await c.request("edge", "/u/api/sessions").catch((x) => x) as HermesApiError;
    expect(e.code).toBe(INSTANCE_UNAVAILABLE);
    expect(e.retryAfterMs).toBe(30_000);
    expect(calls).toBe(1);
    for (let i = 0; i < 20; i++) await c.request("edge", "/u/hermes-cloud/nodes").catch(() => {});
    expect(calls).toBe(1);
  });
  it("writes still go out, and clearInstanceHold resumes reads", async () => {
    let calls = 0;
    const c = mk((async () => { calls++; return calls === 1 ? busy() : new Response("{}", { status: 200 }); }) as typeof fetch);
    await c.request("edge", "/u/api/sessions").catch(() => {});
    await c.request("edge", "/u/api/sessions", { method: "POST", json: {} });
    expect(calls).toBe(2);
    await c.request("edge", "/u/api/sessions").catch(() => {});
    expect(calls).toBe(2);
    c.clearInstanceHold();
    await c.request("edge", "/u/api/sessions");
    expect(calls).toBe(3);
  });
  it("control (api) requests are never held", async () => {
    let calls = 0;
    const c = mk((async () => { calls++; return calls === 1 ? busy() : new Response("{}", { status: 200 }); }) as typeof fetch);
    await c.request("edge", "/u/api/sessions").catch(() => {});
    await c.request("api", "/v1/me");
    expect(calls).toBe(2);
  });
});
