import { describe, expect, it } from "vitest";
import { createMockShopify, mockOAuthInstall, verifyOAuthHmac, MOCK_SHOP, MOCK_TOKEN } from "./index.js";
import { gql, gqlBody, makeMock, NOW, raw } from "./test-utils.js";

describe("auth and scopes", () => {
  it("rejects a missing access token with 401", async () => {
    const m = makeMock();
    const r = await raw(m, "{ shop { name } }", undefined, null);
    expect(r.status).toBe(401);
    expect(String(r.body.errors)).toContain("Invalid API key or access token");
  });

  it("rejects a wrong token with 401 and logs the call", async () => {
    const m = makeMock();
    const r = await raw(m, "{ shop { name } }", undefined, "shpat_wrong");
    expect(r.status).toBe(401);
    expect(m.calls.at(-1)).toMatchObject({ token: "shpat_wrong", status: 401 });
  });

  it("serves the shop with the right token and stamps x-request-id", async () => {
    const m = makeMock();
    const r = await raw(m, "{ shop { name myshopifyDomain currencyCode plan { displayName } primaryDomain { host url } } }");
    expect(r.status).toBe(200);
    expect(r.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.body.data.shop).toMatchObject({ name: "Demo Store", myshopifyDomain: MOCK_SHOP, currencyCode: "USD", plan: { displayName: "Basic" } });
    expect(r.body.data.shop.primaryDomain.host).toBe(MOCK_SHOP);
  });

  it("revokeToken makes the current token 401 and a new OAuth exchange issues a fresh one", async () => {
    const m = makeMock();
    m.revokeToken();
    expect((await raw(m, "{ shop { name } }")).status).toBe(401);
    const res = await m.fetch(`https://${MOCK_SHOP}/admin/oauth/access_token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: "c", client_secret: "s", code: "abc" }) });
    const j = await res.json();
    expect(j.access_token).toMatch(/^shpat_mock_/);
    expect(j.access_token).not.toBe(MOCK_TOKEN);
    expect((await raw(m, "{ shop { name } }", undefined, j.access_token)).status).toBe(200);
  });

  it("returns ACCESS_DENIED with the real message when read_orders is missing", async () => {
    const m = makeMock({ scopes: ["read_products"] });
    const b = await gqlBody(m, "{ orders(first: 1) { nodes { id } } }");
    expect(b.errors[0].message).toBe("Access denied for orders field. Required access: `read_orders` access scope.");
    expect(b.errors[0].extensions).toMatchObject({ code: "ACCESS_DENIED", requiredAccess: "`read_orders` access scope." });
    expect(b.errors[0].path).toEqual(["orders"]);
  });

  it("enforces write scopes on mutations and treats write_x as read_x", async () => {
    const m = makeMock({ scopes: ["read_products"] });
    const id = (await gql(m, "{ products(first: 1) { nodes { id } } }")).products.nodes[0].id;
    const b = await gqlBody(m, `mutation { productUpdate(product: { id: "${id}", title: "x" }) { product { id } userErrors { message } } }`);
    expect(b.errors[0].extensions.code).toBe("ACCESS_DENIED");
    expect(b.errors[0].message).toContain("`write_products`");
    m.setScopes(["write_products"]);
    expect((await gql(m, "{ products(first: 1) { nodes { id } } }")).products.nodes).toHaveLength(1);
    const ok = await gql(m, `mutation { productUpdate(product: { id: "${id}", title: "Renamed" }) { product { title } userErrors { message } } }`);
    expect(ok.productUpdate.product.title).toBe("Renamed");
  });

  it("currentAppInstallation lists the granted scopes", async () => {
    const m = makeMock({ scopes: ["read_products", "write_orders"] });
    const d = await gql(m, "{ currentAppInstallation { accessScopes { handle } } }");
    expect(d.currentAppInstallation.accessScopes.map((s: any) => s.handle)).toEqual(["read_products", "write_orders"]);
  });

  it("answers unimplemented root fields with a clear error, never a silent null", async () => {
    const m = makeMock();
    const b = await gqlBody(m, "{ cashDrawers(first: 1) { nodes { id } } }");
    expect(b.errors[0].message).toBe("mock-shopify: cashDrawers is not implemented");
    expect(b.errors[0].extensions.code).toBe("NOT_IMPLEMENTED");
  });
});

describe("validation like Shopify", () => {
  it("rejects unknown fields with undefinedField", async () => {
    const m = makeMock();
    const b = await gqlBody(m, "{ products(first: 1) { nodes { id nonsense } } }");
    expect(b.data).toBeUndefined();
    expect(b.errors[0].message).toBe("Field 'nonsense' doesn't exist on type 'Product'");
    expect(b.errors[0].extensions).toMatchObject({ code: "undefinedField", typeName: "Product", fieldName: "nonsense" });
    expect(b.errors[0].path).toEqual(["query", "products", "nodes", "nonsense"]);
  });

  it("rejects unknown arguments and missing required arguments", async () => {
    const m = makeMock();
    const a = await gqlBody(m, "{ products(first: 1, bogus: 2) { nodes { id } } }");
    expect(a.errors[0].extensions.code).toBe("argumentNotAccepted");
    const r = await gqlBody(m, "{ product { id } }");
    expect(r.errors[0].extensions.code).toBe("missingRequiredArguments");
  });

  it("reports parse errors and variable coercion errors", async () => {
    const m = makeMock();
    const p = await gqlBody(m, "{ shop { name ");
    expect(p.errors[0].message).toMatch(/Parse error/);
    const v = await gqlBody(m, "mutation($i: CollectionInput!) { collectionCreate(input: $i) { userErrors { message } } }", { i: { title: 5 } });
    expect(v.errors[0].extensions.code).toBe("INVALID_VARIABLE");
    const n = await gqlBody(m, "mutation($id: ID!) { productDelete(input: { id: $id }) { deletedProductId } }", {});
    expect(n.errors[0].extensions.code).toBe("INVALID_VARIABLE");
    expect(n.errors[0].message).toContain("Variable $id of type ID!");
  });

  it("requires first or last on connections and caps first at 250", async () => {
    const m = makeMock();
    expect((await gqlBody(m, "{ products { nodes { id } } }")).errors[0].message).toBe("you must provide one of first or last");
    expect((await gqlBody(m, "{ products(first: 251) { nodes { id } } }")).errors[0].message).toContain("exceeds the `first` limit of 250");
  });

  it("warns about invalid search fields in extensions.search", async () => {
    const m = makeMock();
    const b = await gqlBody(m, `{ products(first: 2, query: "nonsense_field:abc") { nodes { id } } }`);
    expect(b.data.products.nodes).toHaveLength(2);
    expect(b.extensions.search[0].warnings[0]).toMatchObject({ field: "nonsense_field", message: "Invalid search field for this query." });
  });
});

describe("cost, throttling and injected failures", () => {
  it("returns extensions.cost with throttleStatus", async () => {
    const m = makeMock();
    const b = await gqlBody(m, "{ products(first: 5) { nodes { id title } } }");
    expect(b.extensions.cost.requestedQueryCost).toBeGreaterThan(0);
    expect(b.extensions.cost.actualQueryCost).toBeLessThanOrEqual(b.extensions.cost.requestedQueryCost);
    expect(b.extensions.cost.throttleStatus).toMatchObject({ maximumAvailable: 2000, restoreRate: 100 });
    expect(b.extensions.cost.throttleStatus.currentlyAvailable).toBeLessThan(2000);
  });

  it("refuses queries above the single-query cost cap with MAX_COST_EXCEEDED", async () => {
    const m = makeMock();
    const b = await gqlBody(m, "{ products(first: 250) { nodes { id variants(first: 250) { nodes { id inventoryItem { id inventoryLevels(first: 50) { nodes { id } } } } } } } }");
    expect(b.errors[0].extensions.code).toBe("MAX_COST_EXCEEDED");
    expect(b.errors[0].extensions.cost).toBeGreaterThan(1000);
    expect(b.data).toBeUndefined();
  });

  it("throttleNext(n) returns THROTTLED n times then recovers", async () => {
    const m = makeMock();
    m.throttleNext(2);
    for (let i = 0; i < 2; i++) {
      const b = await gqlBody(m, "{ shop { name } }");
      expect(b.errors[0].extensions.code).toBe("THROTTLED");
      expect(b.extensions.cost.throttleStatus.maximumAvailable).toBe(2000);
    }
    expect((await gqlBody(m, "{ shop { name } }")).data.shop.name).toBe("Demo Store");
  });

  it("drains the cost bucket and restores it as time passes", async () => {
    let t = NOW;
    const m = createMockShopify({ seed: "demo", now: () => t });
    const heavy = "{ products(first: 40) { nodes { id title variants(first: 10) { nodes { id sku } } } } }";
    let throttled = 0;
    for (let i = 0; i < 40; i++) { const b = await gqlBody(m, heavy); if (b.errors?.[0]?.extensions?.code === "THROTTLED") throttled++; }
    expect(throttled).toBeGreaterThan(0);
    t += 60_000;
    const b = await gqlBody(m, heavy);
    expect(b.errors).toBeUndefined();
  });

  it("failNext('500') / ('503') / ('429') produce HTTP errors once", async () => {
    const m = makeMock();
    m.failNext("500");
    expect((await raw(m, "{ shop { name } }")).status).toBe(500);
    m.failNext("503");
    const r503 = await raw(m, "{ shop { name } }");
    expect(r503.status).toBe(503);
    m.failNext("429");
    const r429 = await raw(m, "{ shop { name } }");
    expect(r429.status).toBe(429);
    expect(r429.headers.get("retry-after")).toBe("2.0");
    expect((await raw(m, "{ shop { name } }")).status).toBe(200);
  });

  it("failNext('network') rejects fetch; 'network_after' applies the mutation first", async () => {
    const m = makeMock();
    m.failNext("network");
    await expect(raw(m, "{ shop { name } }")).rejects.toThrow("fetch failed");
    const before = m.store.list("pages").length;
    m.failNext("network_after", { when: "mutation" });
    await expect(raw(m, `mutation { pageCreate(page: { title: "Ghost" }) { page { id } } }`)).rejects.toThrow("fetch failed");
    expect(m.store.list("pages").length).toBe(before + 1);
  });

  it("failNext can target queries or mutations only", async () => {
    const m = makeMock();
    m.failNext("500", { when: "mutation" });
    expect((await raw(m, "{ shop { name } }")).status).toBe(200);
    expect((await raw(m, `mutation { pageCreate(page: { title: "T" }) { page { id } } }`)).status).toBe(500);
  });

  it("records every call in mock.calls", async () => {
    const m = makeMock();
    await gql(m, "query Shop { shop { name } }");
    expect(m.calls.at(-1)).toMatchObject({ operationName: null, mutation: false, status: 200, token: MOCK_TOKEN });
    expect(m.calls.at(-1)!.query).toContain("shop");
  });
});

describe("OAuth", () => {
  it("fabricates an HMAC-signed callback that verifies with the secret only", () => {
    const i = mockOAuthInstall({ clientSecret: "topsecret", state: "st-1" });
    const params = Object.fromEntries(i.searchParams);
    expect(params.shop).toBe(MOCK_SHOP);
    expect(verifyOAuthHmac(params, "topsecret")).toBe(true);
    expect(verifyOAuthHmac({ ...params, shop: "evil.myshopify.com" }, "topsecret")).toBe(false);
    expect(verifyOAuthHmac(params, "other")).toBe(false);
  });

  it("exchanges a code for a token once and reports the granted scope", async () => {
    const m = createMockShopify({ scopes: ["read_products", "write_orders"], oauth: { clientId: "cid", clientSecret: "sec" } });
    const url = `https://${MOCK_SHOP}/admin/oauth/access_token`;
    const body = (code: string, secret = "sec") => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_id: "cid", client_secret: secret, code }) });
    const ok = await m.fetch(url, body("good-code"));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ access_token: MOCK_TOKEN, scope: "read_products,write_orders" });
    expect((await m.fetch(url, body("good-code"))).status).toBe(400);
    expect((await m.fetch(url, body("other", "wrong"))).status).toBe(400);
  });

  it("404s for another shop's host", async () => {
    const m = makeMock();
    const r = await m.fetch("https://other.myshopify.com/admin/api/2026-04/graphql.json", { method: "POST", body: "{}" });
    expect(r.status).toBe(404);
  });
});
