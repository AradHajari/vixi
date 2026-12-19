import { describe, expect, it } from "vitest";
import { LiteLLMAdmin } from "@/lib/litellm";

type Call = { method: string; url: string; auth: string | null; body: unknown };

function fakeFetch(responses: Record<string, { status: number; body: unknown }>) {
  const calls: Call[] = [];
  const impl = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    calls.push({
      method: init?.method ?? "GET",
      url: url.pathname + url.search,
      auth: headers.get("authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const r = responses[url.pathname] ?? { status: 404, body: { error: "not found" } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { calls, impl };
}

const settings = { alias: "vixi-user-u1", userId: "u1", plan: "plus", models: ["claude-sonnet-5-5"], dailyUsd: 5 };

describe("LiteLLMAdmin", () => {
  it("generates a key with the plan budget, reset daily, using the master key", async () => {
    const f = fakeFetch({ "/key/generate": { status: 200, body: { key: "sk-virtual" } } });
    const admin = new LiteLLMAdmin("http://litellm:4000", "sk-master", f.impl);
    await expect(admin.generate(settings)).resolves.toBe("sk-virtual");
    expect(f.calls[0]).toMatchObject({
      method: "POST",
      url: "/key/generate",
      auth: "Bearer sk-master",
      body: { key_alias: "vixi-user-u1", models: ["claude-sonnet-5-5"], max_budget: 5, budget_duration: "1d" },
    });
  });

  it("treats a missing key as absent and a missing alias as deleted", async () => {
    const f = fakeFetch({ "/key/delete": { status: 404, body: {} } });
    const admin = new LiteLLMAdmin("http://litellm:4000", "sk-master", f.impl);
    await expect(admin.exists("sk-gone")).resolves.toBe(false);
    await expect(admin.deleteByAlias("vixi-user-u1")).resolves.toBeUndefined();
  });

  it("surfaces server errors", async () => {
    const f = fakeFetch({ "/key/generate": { status: 500, body: { error: "boom" } } });
    const admin = new LiteLLMAdmin("http://litellm:4000", "sk-master", f.impl);
    await expect(admin.generate(settings)).rejects.toThrow(/500/);
  });
});
