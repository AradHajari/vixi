import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { adminEmails, assertSameOrigin, isAdmin } from "@/lib/admin/auth";
import { parseBundle } from "@/lib/admin/bundle";
import { listKeySpend } from "@/lib/admin/spend";

afterEach(() => vi.unstubAllEnvs());

const req = (h: Record<string, string>) => new Request("https://app.vixi.test/api/admin/x", { method: "POST", headers: h });

describe("admin allowlist", () => {
  it("is exact emails only, case-insensitive, and empty means nobody", () => {
    vi.stubEnv("VIXI_ADMIN_EMAILS", " Ops@Tavix.dev, , nonsense ,b@x.io");
    expect([...adminEmails()]).toEqual(["ops@tavix.dev", "b@x.io"]);
    expect(isAdmin({ email: "OPS@tavix.dev", emailVerified: true })).toBe(true);
    expect(isAdmin({ email: "ops@tavix.dev", emailVerified: false })).toBe(false);
    expect(isAdmin({ email: "evil-ops@tavix.dev", emailVerified: true })).toBe(false);
    vi.stubEnv("VIXI_ADMIN_EMAILS", "");
    expect(isAdmin({ email: "ops@tavix.dev", emailVerified: true })).toBe(false);
  });

  it("accepts mutations only from the console's own origin", () => {
    expect(() => assertSameOrigin(req({ origin: "https://app.vixi.test" }))).not.toThrow();
    expect(() => assertSameOrigin(req({ "sec-fetch-site": "same-origin" }))).not.toThrow();
    expect(() => assertSameOrigin(req({ origin: "https://evil.example" }))).toThrow(ApiError);
    expect(() => assertSameOrigin(req({}))).toThrow(ApiError);
  });
});

describe("diagnostics bundle", () => {
  it("reads upstream's envelope", () => {
    const gz = gzipSync(JSON.stringify({ format: "hermes-debug-share/1", redacted: true, created: "2026-12-06T00:00:00Z", files: { report: "r", "agent.log": "a", junk: 3 } }));
    expect(parseBundle(gz)).toEqual({
      format: "hermes-debug-share/1",
      redacted: true,
      created: "2026-12-06T00:00:00Z",
      files: [
        { label: "report", text: "r" },
        { label: "agent.log", text: "a" },
      ],
    });
    expect(() => parseBundle(gzipSync("{}"))).toThrow(/Not a diagnostics bundle/);
  });
});

describe("model spend", () => {
  it("pages through LiteLLM's key list and keeps per-user today and total spend", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: URL, init: RequestInit) => {
      seen.push(`${url.searchParams.get("page")}:${(init.headers as Record<string, string>).authorization}`);
      const page = Number(url.searchParams.get("page"));
      const keys =
        page === 1
          ? [{ user_id: "u1", key_alias: "vixi-user-u1", spend: 0.5, total_spend: 3, max_budget: 5, budget_reset_at: "2026-12-07T00:00:00Z", models: ["m"] }, { user_id: null }]
          : [{ user_id: "u2", spend: 0, total_spend: null, max_budget: null }];
      return Response.json({ keys, total_pages: 2 });
    }) as unknown as typeof fetch;
    const out = await listKeySpend({ baseUrl: "http://litellm.test:4000", masterKey: "sk-m", fetchImpl });
    expect(seen).toEqual(["1:Bearer sk-m", "2:Bearer sk-m"]);
    expect(out).toEqual([
      { userId: "u1", alias: "vixi-user-u1", spendToday: 0.5, spendTotal: 3, budget: 5, resetsAt: "2026-12-07T00:00:00Z", lastActive: null, models: ["m"] },
      { userId: "u2", alias: null, spendToday: 0, spendTotal: 0, budget: null, resetsAt: null, lastActive: null, models: [] },
    ]);
  });
});
