import { describe, expect, it } from "vitest";
import { ShopifyApi } from "./shopify";

function fake() {
  const calls: Array<{ path: string; init?: { method?: string; json?: unknown } }> = [];
  const api = new ShopifyApi(async <T,>(path: string, init?: { method?: string; json?: unknown }) => { calls.push({ path, init }); return undefined as T; });
  return { api, calls };
}

describe("ShopifyApi", () => {
  it("connects with one-tap install or an Admin API token", async () => {
    const { api, calls } = fake();
    await api.connectStart("acme");
    await api.connectToken({ shop: "acme.myshopify.com", token: "shpat_x" });
    expect(calls).toEqual([
      { path: "/v1/shopify/connect/start", init: { method: "POST", json: { shop: "acme" } } },
      { path: "/v1/shopify/connect/token", init: { method: "POST", json: { shop: "acme.myshopify.com", token: "shpat_x" } } },
    ]);
  });
  it("encodes ids and builds query strings", async () => {
    const { api, calls } = fake();
    await api.restoreChange("a/b", { dryRun: true });
    await api.changes({ storeId: "s1", limit: 30, before: 9 });
    await api.changes();
    await api.decideApproval("x y", true);
    await api.codingTasks();
    expect(calls.map((c) => c.path)).toEqual([
      "/v1/shopify/changes/a%2Fb/restore", "/v1/shopify/changes?storeId=s1&limit=30&before=9", "/v1/shopify/changes",
      "/v1/shopify/approvals/x%20y/decide", "/v1/shopify/coding-tasks",
    ]);
    expect(calls[0]!.init).toEqual({ method: "POST", json: { dryRun: true } });
    expect(calls[3]!.init).toEqual({ method: "POST", json: { approve: true } });
  });
});
