import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_SHOP, MOCK_TOKEN, mockOAuthInstall, startMockShopifyServer, verifyOAuthHmac, type MockShopifyServer } from "./index.js";
import { NOW } from "./test-utils.js";

let srv: MockShopifyServer;
beforeAll(async () => { srv = await startMockShopifyServer({ seed: "demo", now: () => NOW, port: 0 }); });
afterAll(async () => { await srv.close(); });

const post = (query: string, variables?: unknown, token: string | null = MOCK_TOKEN) =>
  fetch(srv.graphqlUrl, { method: "POST", headers: { "content-type": "application/json", ...(token ? { "x-shopify-access-token": token } : {}) }, body: JSON.stringify({ query, variables }) });

describe("HTTP server mode", () => {
  it("serves GraphQL over real HTTP with the same behaviour", async () => {
    const r = await post("{ shop { name myshopifyDomain } productsCount { count } }");
    expect(r.status).toBe(200);
    expect(r.headers.get("x-request-id")).toBeTruthy();
    expect(r.headers.get("x-shopify-api-version")).toBe("2026-04");
    const j: any = await r.json();
    expect(j.data.shop).toEqual({ name: "Demo Store", myshopifyDomain: MOCK_SHOP });
    expect(j.data.productsCount.count).toBe(30);
    expect(j.extensions.cost.throttleStatus.maximumAvailable).toBe(2000);
  });

  it("rejects bad tokens with 401 and wrong methods", async () => {
    expect((await post("{ shop { name } }", undefined, "nope")).status).toBe(401);
    expect((await post("{ shop { name } }", undefined, null)).status).toBe(401);
    expect((await fetch(srv.graphqlUrl, { method: "GET" })).status).toBe(405);
    expect((await fetch(`${srv.url}/nowhere`)).status).toBe(404);
  });

  it("applies mutations that later requests see, and exposes the store for assertions", async () => {
    const r = await post(`mutation { pageCreate(page: { title: "Over HTTP" }) { page { id handle } userErrors { message } } }`);
    const j: any = await r.json();
    expect(j.data.pageCreate.page.handle).toBe("over-http");
    const again: any = await (await post(`{ pages(first: 10, query: "title:http") { nodes { id } } }`)).json();
    expect(again.data.pages.nodes).toHaveLength(1);
    expect(srv.mock.store.list("pages").some((p) => p.title === "Over HTTP")).toBe(true);
    expect(srv.mock.calls.at(-1)!.query).toContain("pages(first: 10");
  });

  it("injected failures work across the wire: 5xx, throttle and dropped connections", async () => {
    srv.mock.failNext("502");
    expect((await post("{ shop { name } }")).status).toBe(502);
    srv.mock.throttleNext(1);
    const t: any = await (await post("{ shop { name } }")).json();
    expect(t.errors[0].extensions.code).toBe("THROTTLED");
    srv.mock.failNext("network");
    await expect(post("{ shop { name } }")).rejects.toThrow();
    expect((await post("{ shop { name } }")).status).toBe(200);
  });

  it("serves the OAuth token exchange and the bulk result file", async () => {
    const x = await fetch(`${srv.url}/admin/oauth/access_token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: "a", client_secret: "b", code: "http-code" }) });
    const body: any = await x.json();
    expect(body.access_token).toBe(MOCK_TOKEN);
    expect(body.scope).toContain("write_products");
    await post(`mutation { bulkOperationRunQuery(query: "{ collections { edges { node { id title } } } }") { bulkOperation { id } } }`);
    let cur: any;
    for (let i = 0; i < 4; i++) cur = ((await (await post(`{ currentBulkOperation { status url objectCount } }`)).json()) as any).data.currentBulkOperation;
    expect(cur.status).toBe("COMPLETED");
    expect(cur.url.startsWith(srv.url)).toBe(true);
    const file = await (await fetch(cur.url)).text();
    expect(file.trim().split("\n")).toHaveLength(5);
    expect((await fetch(`${srv.url}/__mock/bulk/1.jsonl`)).status).toBe(404);
  });

  it("works with the signed install helper end to end", () => {
    const i = mockOAuthInstall({ clientSecret: "shh", state: "abc", shop: MOCK_SHOP, timestamp: 1_760_000_000 });
    expect(i.query).toContain("hmac=");
    expect(verifyOAuthHmac(Object.fromEntries(new URLSearchParams(i.query)), "shh")).toBe(true);
    expect(i.code).toMatch(/^mockcode_/);
  });
});
