import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSchema, parse, validate, type GraphQLSchema } from "graphql";
import { beforeAll, describe, expect, it } from "vitest";
import type { Ctx } from "../src/context";
import { bulkQuery } from "../src/services/shopify/bulk";
import { hasIntrospection, inspectOperation, topLevelCalls } from "../src/services/shopify/operation";
import { OVERVIEW_QUERIES, storeOverview } from "../src/services/shopify/overview";
import { classifyMutation, MUTATION_CATALOG } from "../src/services/shopify/risk";
import { boundedResult, DEFAULT_LIMITS, executeGraphql } from "../src/services/shopify/transport";
import type { ClientIdentity, NormalizedResult, ShopBinding, TopLevelCall } from "../src/services/shopify/types";

const here = dirname(fileURLToPath(import.meta.url));
const SDL = readFileSync(resolve(here, "../../../packages/shopify-schema/admin-2026-04.graphql"), "utf8");
let schema: GraphQLSchema;
beforeAll(() => { schema = buildSchema(SDL); }, 60_000);

const L = DEFAULT_LIMITS;
const binding = (over: Partial<ShopBinding> = {}): ShopBinding => ({
  storeId: "s1", userId: "u1", shop: "acme.myshopify.com", apiVersion: "2026-04", scopes: null,
  approvalMode: "storefront", confirmHighRisk: false, getToken: async () => "shpat_test", ...over,
});

type Handler = (url: string, init: RequestInit, n: number) => Response | Promise<Response>;
function fakeCtx(handler: Handler, clock = { t: 1_800_000_000_000 }) {
  const calls: Array<{ url: string; init: RequestInit; body: any }> = [];
  const fetchFn = (async (url: any, init: RequestInit = {}) => {
    let body: any = null;
    try { body = typeof init.body === "string" ? JSON.parse(init.body) : null; } catch { /* not json */ }
    calls.push({ url: String(url), init, body });
    return handler(String(url), init, calls.length);
  }) as typeof fetch;
  const ctx = { fetch: fetchFn, clock: { now: () => clock.t } } as unknown as Ctx;
  return { ctx, calls, clock };
}
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "x-request-id": "req-1" }, ...init });
const noSleep = { sleep: async () => {} };

// ---------------------------------------------------------------- operation
describe("operation", () => {
  it("inspects a query and a mutation", () => {
    const q = inspectOperation("query Q { shop { name } }", {}, null, L);
    expect(q.operationType).toBe("query"); expect(q.operationName).toBe("Q"); expect(q.topLevelFields).toEqual(["shop"]);
    const m = inspectOperation("mutation { a: productDelete(input:{id:\"gid://shopify/Product/1\"}) { deletedProductId } tagsAdd(id:\"x\", tags:[\"a\"]) { node { id } } }", null, null, L);
    expect(m.operationType).toBe("mutation"); expect(m.topLevelFields).toEqual(["productDelete", "tagsAdd"]);
  });
  it("rejects syntax errors, empty docs, subscriptions", () => {
    expect(() => inspectOperation("query {", {}, null, L)).toThrow(expect.objectContaining({ code: "GRAPHQL_PARSE" }));
    expect(() => inspectOperation("fragment F on Shop { name }", {}, null, L)).toThrow(expect.objectContaining({ code: "GRAPHQL_PARSE" }));
    expect(() => inspectOperation("subscription { x }", {}, null, L)).toThrow(/Subscriptions/);
  });
  it("requires operationName for multiple operations and picks the named one", () => {
    const doc = "query A { shop { name } } mutation B { tagsAdd(id:\"x\", tags:[]) { node { id } } }";
    expect(() => inspectOperation(doc, {}, null, L)).toThrow(/operation_name/);
    expect(() => inspectOperation(doc, {}, "Z", L)).toThrow(/not found/);
    expect(inspectOperation(doc, {}, "B", L).operationType).toBe("mutation");
  });
  it("enforces depth, aliases, fragments, fields, document and variable size", () => {
    const deep = (n: number) => "query { " + "a { ".repeat(n) + "b" + " }".repeat(n) + " }";
    expect(() => inspectOperation(deep(24), {}, null, L)).not.toThrow();
    expect(() => inspectOperation(deep(26), {}, null, L)).toThrow(expect.objectContaining({ code: "DOCUMENT_LIMIT" }));
    const aliases = (n: number) => "query { " + Array.from({ length: n }, (_, i) => `a${i}: shop { name }`).join(" ") + " }";
    expect(() => inspectOperation(aliases(100), {}, null, L)).not.toThrow();
    expect(() => inspectOperation(aliases(101), {}, null, L)).toThrow(/aliases/);
    const frags = Array.from({ length: 101 }, (_, i) => `fragment F${i} on Shop { name }`).join(" ");
    expect(() => inspectOperation(`query { shop { ...F0 } } ${frags}`, {}, null, L)).toThrow(/fragments/);
    const many = "query { " + Array.from({ length: 5001 }, () => "shop").join(" ") + " }";
    expect(() => inspectOperation(many, {}, null, { ...L, maxDocumentBytes: 1_000_000 })).toThrow(/fields/);
    expect(() => inspectOperation("query { shop { name } }", {}, null, { ...L, maxDocumentBytes: 10 })).toThrow(expect.objectContaining({ code: "DOCUMENT_LIMIT" }));
    expect(() => inspectOperation("query { shop { name } }", { x: "y".repeat(100) }, null, { ...L, maxVariablesBytes: 50 })).toThrow(expect.objectContaining({ code: "VARIABLES_LIMIT" }));
    expect(() => inspectOperation("query { shop { name } }", [1], null, L)).toThrow(expect.objectContaining({ code: "VARIABLES_LIMIT" }));
  });
  it("counts depth through fragments and survives fragment cycles", () => {
    const doc = "query { shop { ...A } } fragment A on Shop { x { ...B } } fragment B on X { y { ...A } }";
    expect(() => inspectOperation(doc, {}, null, L)).not.toThrow();
  });
  it("detects introspection but not __typename", () => {
    expect(hasIntrospection(parse("query { __schema { types { name } } }"))).toBe(true);
    expect(hasIntrospection(parse("query { __type(name:\"Shop\") { name } }"))).toBe(true);
    expect(hasIntrospection(parse("query { shop { __typename name } }"))).toBe(false);
  });
  it("refuses introspection in a query or mutation document (not __typename), and lists collectionAddProductsV2", () => {
    expect(() => inspectOperation("query { __schema { types { name } } }", {}, null, L)).toThrow(/Introspection/);
    expect(() => inspectOperation("query { shop { name } t: __type(name:\"Shop\") { name } }", {}, null, L)).toThrow(/Introspection/);
    expect(() => inspectOperation("query { shop { __typename name } }", {}, null, L)).not.toThrow();
    expect(MUTATION_CATALOG.collectionAddProductsV2?.impact).toBe("storefront");
  });
  it("resolves top-level call args from variables, defaults and aliases", () => {
    const doc = "mutation M($id: ID!, $n: Int = 5) { x: productDelete(input:{id:$id}) { deletedProductId } inventoryAdjustQuantities(input:{reason:\"r\", name:\"available\", changes:[{delta:$n, inventoryItemId:\"i\", locationId:\"l\"}]}) { userErrors { message } } ...F } fragment F on Mutation { tagsAdd(id:\"g\", tags:[\"a\"]) { node { id } } }";
    const { ast, operation } = inspectOperation(doc, { id: "gid://shopify/Product/9" }, null, L);
    const calls = topLevelCalls(ast, operation, { id: "gid://shopify/Product/9" });
    expect(calls.map((c) => [c.field, c.alias])).toEqual([["productDelete", "x"], ["inventoryAdjustQuantities", "inventoryAdjustQuantities"], ["tagsAdd", "tagsAdd"]]);
    expect(calls[0]!.args).toEqual({ input: { id: "gid://shopify/Product/9" } });
    expect((calls[1]!.args.input as any).changes[0].delta).toBe(5);
  });
});

// ---------------------------------------------------------------- risk
const call = (field: string, args: Record<string, unknown> = {}): TopLevelCall => ({ field, alias: field, args });
const hermes: ClientIdentity = { kind: "hermes", label: "Hermes" };
const claude: ClientIdentity = { kind: "claude_code", label: "Claude Code" };
const codex: ClientIdentity = { kind: "codex", label: "Codex" };
const classify = (calls: TopLevelCall[], mode: "all_mutations" | "storefront" | "full_auto", confirmHighRisk = false, client = hermes) =>
  classifyMutation(calls, { approvalMode: mode, confirmHighRisk }, client);

describe("risk catalog", () => {
  it("has at least 80 entries and every key is a real Mutation field in the SDL", () => {
    const keys = Object.keys(MUTATION_CATALOG);
    expect(keys.length).toBeGreaterThanOrEqual(80);
    const fields = schema.getMutationType()!.getFields();
    const bad = keys.filter((k) => !fields[k]);
    expect(bad).toEqual([]);
    for (const k of keys) {
      expect(MUTATION_CATALOG[k]!.title.length).toBeGreaterThan(3);
      expect(["internal", "storefront", "customer", "money", "destructive"]).toContain(MUTATION_CATALOG[k]!.impact);
    }
  });
  it("marks the documented HIGH fields", () => {
    for (const f of ["refundCreate", "returnRefund", "orderCapture", "orderMarkAsPaid", "orderCancel", "giftCardCredit", "storeCreditAccountCredit", "orderEditCommit",
      "productDelete", "customerDelete", "orderDelete", "themeDelete", "locationDelete", "marketDelete", "discountCodeDelete", "discountAutomaticDelete", "productVariantsBulkDelete", "bulkOperationRunMutation", "transactionVoid"]) {
      expect(MUTATION_CATALOG[f]?.risk, f).toBe("high");
    }
  });
});

describe("classifyMutation", () => {
  const internal = [call("tagsAdd", { id: "gid://shopify/Product/1", tags: ["a"] })];
  const storefront = [call("productUpdate", { product: { id: "gid://shopify/Product/1", title: "Mug" } })];
  const high = [call("refundCreate", { input: { orderId: "gid://shopify/Order/1042", transactions: [{ amount: "24.00", gateway: "g", kind: "REFUND", orderId: "gid://shopify/Order/1042" }], currency: "USD" } })];

  it("approval matrix: mode x client x impact", () => {
    type Row = [string, TopLevelCall[], boolean, boolean, boolean]; // label, calls, all_mutations, storefront, full_auto (hermes, confirmHighRisk off)
    const rows: Row[] = [["internal", internal, true, false, false], ["storefront", storefront, true, true, false], ["high", high, true, true, false]];
    for (const [label, calls, a, s, f] of rows) {
      for (const client of [hermes, claude, codex, { kind: "user", label: "u" } as ClientIdentity]) {
        const external = client.kind === "claude_code" || client.kind === "codex";
        const isHigh = label === "high";
        expect(classify(calls, "all_mutations", false, client).requiresApproval, `${label}/all/${client.kind}`).toBe(a);
        expect(classify(calls, "storefront", false, client).requiresApproval, `${label}/sf/${client.kind}`).toBe(s);
        expect(classify(calls, "full_auto", false, client).requiresApproval, `${label}/auto/${client.kind}`).toBe(f || (external && isHigh));
      }
    }
  });
  it("confirmHighRisk makes HIGH ask in full_auto, nothing else", () => {
    expect(classify(high, "full_auto", true).requiresApproval).toBe(true);
    expect(classify(storefront, "full_auto", true).requiresApproval).toBe(false);
    expect(classify(internal, "full_auto", true).requiresApproval).toBe(false);
  });
  it("external agents always ask for HIGH, even in full_auto without confirmHighRisk", () => {
    expect(classify(high, "full_auto", false, claude).requiresApproval).toBe(true);
    expect(classify(high, "full_auto", false, codex).requiresApproval).toBe(true);
    expect(classify(storefront, "full_auto", false, claude).requiresApproval).toBe(false);
  });
  it("impact is the worst among fields; risk is high when any field is", () => {
    const c = classify([...internal, ...storefront, ...high], "full_auto");
    expect(c.impact).toBe("money"); expect(c.risk).toBe("high");
    expect(c.fields).toEqual(["tagsAdd", "productUpdate", "refundCreate"]);
    expect(classify([call("productDelete", { input: { id: "gid://shopify/Product/1" } })], "full_auto").impact).toBe("destructive");
    expect(classify(internal, "full_auto").impact).toBe("internal");
  });
  it("unknown fields fail closed: Run <field>, storefront impact, asks in storefront mode", () => {
    const c = classify([call("fooBarBaz")], "storefront");
    expect(c.title).toBe("Run fooBarBaz"); expect(c.impact).toBe("storefront"); expect(c.unknownFields).toEqual(["fooBarBaz"]); expect(c.requiresApproval).toBe(true); expect(c.risk).toBe("normal");
    expect(classify([call("fooBarBaz")], "full_auto").requiresApproval).toBe(false);
  });
  it("bulk: more than 50 items in an input array is HIGH", () => {
    const variants = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `gid://shopify/ProductVariant/${i}`, price: "1.00" }));
    expect(classify([call("productVariantsBulkUpdate", { productId: "p", variants: variants(50) })], "full_auto").risk).toBe("normal");
    const c = classify([call("productVariantsBulkUpdate", { productId: "p", variants: variants(51) })], "full_auto");
    expect(c.risk).toBe("high"); expect(c.details.join(" ")).toMatch(/51 items/);
    expect(classify([call("tagsAdd", { id: "x", tags: Array.from({ length: 60 }, (_, i) => `t${i}`) })], "storefront").risk).toBe("high");
  });
  it("large inventory deltas are HIGH (sum of |delta| > 500 or > 50 items)", () => {
    const adj = (deltas: number[]) => call("inventoryAdjustQuantities", { input: { reason: "correction", name: "available", changes: deltas.map((delta) => ({ delta, inventoryItemId: "i", locationId: "l" })) } });
    expect(classify([adj([100, -100])], "full_auto").risk).toBe("normal");
    expect(classify([adj([300, -201])], "full_auto").risk).toBe("high");
    expect(classify([adj(Array(51).fill(1))], "full_auto").risk).toBe("high");
    const set = (q: number, from?: number) => call("inventorySetQuantities", { input: { reason: "r", name: "available", quantities: [{ inventoryItemId: "i", locationId: "l", quantity: q, ...(from != null ? { changeFromQuantity: from } : {}) }] } });
    expect(classify([set(520, 500)], "full_auto").risk).toBe("normal");
    expect(classify([set(1000, 100)], "full_auto").risk).toBe("high");
  });
  it("draftOrderComplete is HIGH unless paymentPending", () => {
    expect(classify([call("draftOrderComplete", { id: "gid://shopify/DraftOrder/1" })], "full_auto").risk).toBe("high");
    expect(classify([call("draftOrderComplete", { id: "gid://shopify/DraftOrder/1", paymentPending: true })], "full_auto").risk).toBe("normal");
  });
  it("builds specific titles with formatted money when args allow", () => {
    expect(classify(high, "full_auto").title).toBe("Refund $24.00 on order 1042");
    expect(classify([call("giftCardCredit", { id: "g", creditInput: { creditAmount: { amount: "10", currencyCode: "EUR" } } })], "full_auto").title).toBe("Add €10.00 to a gift card");
    expect(classify([call("returnRefund", { returnRefundInput: { returnId: "r", returnRefundLineItems: [], orderTransactions: [{ parentId: "p", transactionAmount: { amount: "5.5", currencyCode: "USD" } }] } })], "full_auto").title).toBe("Refund $5.50 for a return");
    expect(classify(storefront, "full_auto").title).toBe("Update product “Mug”");
    expect(classify([call("productUpdate", { product: { id: "x" } })], "full_auto").title).toBe("Update a product");
    expect(classify([call("collectionCreate", {})], "full_auto").title).toBe("Create a collection");
  });
  it("joins multiple titles", () => {
    const c = classify([call("pageCreate"), call("pageUpdate"), call("menuUpdate"), call("menuCreate")], "storefront");
    expect(c.title).toBe("Create a page; Update a page; Update a navigation menu (+1 more)");
  });
});

// ---------------------------------------------------------------- transport
describe("transport", () => {
  const Q = "query { shop { name } }";
  const M = "mutation { tagsAdd(id:\"x\", tags:[\"a\"]) { userErrors { field message code } } }";

  it("posts to the shop URL with the token and normalizes data, cost, request id", async () => {
    const { ctx, calls } = fakeCtx(() => json({ data: { shop: { name: "Acme" } }, extensions: { cost: { requestedQueryCost: 2, actualQueryCost: 1, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1999, restoreRate: 100 } } } }));
    const r = await executeGraphql(ctx, binding(), Q, {});
    expect(calls[0]!.url).toBe("https://acme.myshopify.com/admin/api/2026-04/graphql.json");
    expect((calls[0]!.init.headers as any)["x-shopify-access-token"]).toBe("shpat_test");
    expect(calls[0]!.body.query).toBe(Q);
    expect(r).toMatchObject({ ok: true, data: { shop: { name: "Acme" } }, request_id: "req-1", cost: { requested: 2, actual: 1, available: 1999, max: 2000, restoreRate: 100 }, errors: [], user_errors: [] });
  });
  it("collects userErrors and *UserErrors recursively", async () => {
    const { ctx } = fakeCtx(() => json({ data: { productCreate: { product: null, userErrors: [{ field: ["title"], message: "Title can't be blank", code: "BLANK" }] }, a: { b: { mediaUserErrors: [{ field: null, message: "bad media" }] } } } }));
    const r = await executeGraphql(ctx, binding(), M, {});
    expect(r.ok).toBe(false);
    expect(r.user_errors).toEqual([
      { field: ["title"], message: "Title can't be blank", code: "BLANK", path: "productCreate" },
      { field: null, message: "bad media", code: null, path: "a.b" },
    ]);
    expect(r.error_summary.map((e) => e.category)).toEqual(["user_error", "user_error"]);
  });
  it("categorizes access denied, not found and generic errors", async () => {
    const { ctx } = fakeCtx(() => json({ data: null, errors: [
      { message: "Access denied for orders field. Required access: `read_orders` access scope.", extensions: { code: "ACCESS_DENIED" } },
      { message: "Product not found" }, { message: "Something odd" },
    ] }));
    const r = await executeGraphql(ctx, binding(), Q, {});
    expect(r.ok).toBe(false);
    expect(r.error_summary.map((e) => e.category)).toEqual(["missing_scope_or_protected_access", "not_found", "graphql_error"]);
    expect(r.error_summary[0]!.code).toBe("ACCESS_DENIED");
  });
  it("rejects bad documents and oversized inputs before sending", async () => {
    const { ctx, calls } = fakeCtx(() => json({ data: {} }));
    await expect(executeGraphql(ctx, binding(), "query {", {})).rejects.toMatchObject({ code: "GRAPHQL_PARSE" });
    await expect(executeGraphql(ctx, binding({ limits: { maxDocumentBytes: 5 } }), Q, {})).rejects.toMatchObject({ code: "DOCUMENT_LIMIT" });
    await expect(executeGraphql(ctx, binding({ limits: { maxVariablesBytes: 5 } }), Q, { a: "123456789" })).rejects.toMatchObject({ code: "VARIABLES_LIMIT" });
    expect(calls).toHaveLength(0);
  });
  it("retries reads on 5xx with backoff and succeeds", async () => {
    const sleeps: number[] = [];
    const { ctx, calls } = fakeCtx((_u, _i, n) => n < 3 ? new Response("boom", { status: 503 }) : json({ data: { shop: { name: "Acme" } } }));
    const r = await executeGraphql(ctx, binding(), Q, {}, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(r.ok).toBe(true); expect(calls).toHaveLength(3); expect(sleeps).toEqual([500, 1000]);
  });
  it("honors Retry-After on 429 and gives up with THROTTLED after bounded retries", async () => {
    const sleeps: number[] = [];
    const { ctx, calls } = fakeCtx(() => new Response("", { status: 429, headers: { "retry-after": "2" } }));
    await expect(executeGraphql(ctx, binding(), Q, {}, { sleep: async (ms) => { sleeps.push(ms); } })).rejects.toMatchObject({ code: "THROTTLED" });
    expect(calls).toHaveLength(4); expect(sleeps).toEqual([2000, 2000, 2000]);
  });
  it("retries THROTTLED errors in a 200 for reads, using the bucket numbers", async () => {
    const sleeps: number[] = [];
    const cost = { requestedQueryCost: 600, actualQueryCost: null, throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 100, restoreRate: 50 } };
    const { ctx, calls } = fakeCtx((_u, _i, n) => n === 1 ? json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }], extensions: { cost } }) : json({ data: { shop: { name: "A" } } }));
    const r = await executeGraphql(ctx, binding(), Q, {}, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(r.ok).toBe(true); expect(calls).toHaveLength(2); expect(sleeps).toEqual([10_000]);
  });
  it("does not retry reads when retryReads is false", async () => {
    const { ctx, calls } = fakeCtx(() => new Response("", { status: 502 }));
    await expect(executeGraphql(ctx, binding(), Q, {}, { retryReads: false, ...noSleep })).rejects.toMatchObject({ code: "SHOP_UNAVAILABLE" });
    expect(calls).toHaveLength(1);
  });
  it("never retries a mutation: 5xx and network failures are TRANSPORT_AMBIGUITY", async () => {
    const a = fakeCtx(() => new Response("boom", { status: 500 }));
    await expect(executeGraphql(a.ctx, binding(), M, {}, noSleep)).rejects.toMatchObject({ code: "TRANSPORT_AMBIGUITY" });
    expect(a.calls).toHaveLength(1);
    const b = fakeCtx(() => { throw new TypeError("fetch failed"); });
    await expect(executeGraphql(b.ctx, binding(), M, {}, noSleep)).rejects.toMatchObject({ code: "TRANSPORT_AMBIGUITY" });
    expect(b.calls).toHaveLength(1);
    const c = fakeCtx(() => new Response("<html>", { status: 200 }));
    await expect(executeGraphql(c.ctx, binding(), M, {}, noSleep)).rejects.toMatchObject({ code: "TRANSPORT_AMBIGUITY" });
  });
  it("a throttled mutation (429 / THROTTLED) is rejected up front, not ambiguous, and not retried", async () => {
    const a = fakeCtx(() => new Response("", { status: 429 }));
    await expect(executeGraphql(a.ctx, binding(), M, {}, noSleep)).rejects.toMatchObject({ code: "THROTTLED" });
    expect(a.calls).toHaveLength(1);
    const b = fakeCtx(() => json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }));
    await expect(executeGraphql(b.ctx, binding(), M, {}, noSleep)).rejects.toMatchObject({ code: "THROTTLED" });
    expect(b.calls).toHaveLength(1);
  });
  it("maps 401 to UNAUTHORIZED without retrying", async () => {
    const { ctx, calls } = fakeCtx(() => new Response("{\"errors\":\"[API] Invalid API key or access token\"}", { status: 401 }));
    await expect(executeGraphql(ctx, binding(), Q, {}, noSleep)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(calls).toHaveLength(1);
  });
  it("maps 404/402/423 to SHOP_UNAVAILABLE and 403 to a normalized error", async () => {
    for (const s of [402, 404, 423]) {
      const { ctx } = fakeCtx(() => new Response("{}", { status: s }));
      await expect(executeGraphql(ctx, binding(), Q, {}, noSleep)).rejects.toMatchObject({ code: "SHOP_UNAVAILABLE" });
    }
    const { ctx } = fakeCtx(() => new Response("{\"errors\":\"Forbidden\"}", { status: 403 }));
    const r = await executeGraphql(ctx, binding(), Q, {}, noSleep);
    expect(r.ok).toBe(false); expect(r.errors[0]!.message).toBe("Forbidden");
  });
  it("throws QUERY_COST_LIMIT_EXCEEDED when Shopify reports MAX_COST_EXCEEDED or the read cost is over the limit", async () => {
    const a = fakeCtx(() => json({ errors: [{ message: "Query cost is 1500, which exceeds the single query max cost limit (1000).", extensions: { code: "MAX_COST_EXCEEDED" } }] }));
    await expect(executeGraphql(a.ctx, binding(), Q, {}, noSleep)).rejects.toMatchObject({ code: "QUERY_COST_LIMIT_EXCEEDED" });
    const b = fakeCtx(() => json({ data: { shop: {} }, extensions: { cost: { requestedQueryCost: 900 } } }));
    await expect(executeGraphql(b.ctx, binding({ limits: { maxRequestedQueryCost: 500 } }), Q, {}, noSleep)).rejects.toMatchObject({ code: "QUERY_COST_LIMIT_EXCEEDED" });
  });
  it("times out reads (TIMEOUT) and mutations (TRANSPORT_AMBIGUITY)", async () => {
    const hang: Handler = (_u, init) => new Promise((_res, rej) => { init.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); });
    const lim = { timeoutMs: 20 };
    await expect(executeGraphql(fakeCtx(hang).ctx, binding({ limits: lim }), Q, {}, { retryReads: false })).rejects.toMatchObject({ code: "TIMEOUT" });
    await expect(executeGraphql(fakeCtx(hang).ctx, binding({ limits: lim }), M, {})).rejects.toMatchObject({ code: "TRANSPORT_AMBIGUITY" });
  });
  it("truncates oversized responses: data null, truncated, 16 KB sample, errors kept", async () => {
    const big = { items: Array.from({ length: 8000 }, (_, i) => ({ id: `gid://shopify/Product/${i}`, title: "x".repeat(40) })) };
    const { ctx } = fakeCtx(() => json({ data: big }));
    const r = await executeGraphql(ctx, binding(), Q, {});
    expect(r.truncated).toBe(true); expect(r.data).toBeNull(); expect(r.sample!.length).toBe(16 * 1024);
    expect(r.original_size_bytes!).toBeGreaterThan(DEFAULT_LIMITS.maxResponseBytes); expect(r.message).toMatch(/bulk/);
  });
  it("boundedResult leaves small results alone and respects binding limits", () => {
    const r: NormalizedResult = { ok: true, data: { a: "x".repeat(100) }, errors: [], error_summary: [], user_errors: [], cost: { requested: null, actual: null, available: null, max: null, restoreRate: null }, request_id: null };
    expect(boundedResult(binding(), r)).toBe(r);
    expect(boundedResult(binding({ limits: { maxResponseBytes: 50 } }), r)).toMatchObject({ truncated: true, data: null });
  });
});

// ---------------------------------------------------------------- overview
describe("overview", () => {
  it("every overview query validates against the 2026-04 SDL", () => {
    for (const [name, { query }] of Object.entries(OVERVIEW_QUERIES)) {
      const errs = validate(schema, parse(query));
      expect(errs.map((e) => e.message), name).toEqual([]);
    }
  });

  const okBodies: Record<string, unknown> = {
    OverviewShop: { shop: { name: "Acme", myshopifyDomain: "acme.myshopify.com", currencyCode: "USD", plan: { displayName: "Basic" } } },
    OverviewCounts: { products: { count: 12, precision: "EXACT" }, collections: { count: 3, precision: "EXACT" }, customers: { count: 40, precision: "AT_LEAST" }, orders: { count: 99, precision: "EXACT" } },
    OverviewOrders7d: { count: { count: 2, precision: "EXACT" }, orders: { pageInfo: { hasNextPage: false }, nodes: [{ totalPriceSet: { shopMoney: { amount: "10.50", currencyCode: "USD" } } }, { totalPriceSet: { shopMoney: { amount: "20.25", currencyCode: "USD" } } }] } },
    OverviewUnfulfilled: { unfulfilled: { count: 4, precision: "EXACT" } },
    OverviewLowStock: { productVariants: { nodes: [{ id: "gid://shopify/ProductVariant/1", displayName: "Mug - Blue", sku: "M1", inventoryQuantity: 2, product: { id: "p", title: "Mug" } }] } },
    OverviewTheme: { themes: { nodes: [{ id: "gid://shopify/OnlineStoreTheme/1", name: "Dawn", role: "MAIN" }] } },
    OverviewLocations: { locations: { nodes: [{ id: "gid://shopify/Location/1", name: "Main", isActive: true }] } },
  };
  const opName = (q: string) => q.match(/query (\w+)/)![1]!;

  it("fans out in parallel and shapes every section", async () => {
    const { ctx, calls } = fakeCtx((_u, init) => json({ data: okBodies[opName(JSON.parse(init.body as string).query)] }));
    const o: any = await storeOverview(ctx, binding());
    expect(calls).toHaveLength(7);
    expect(o.shop).toBe("acme.myshopify.com"); expect(o.generatedAt).toBe(new Date(1_800_000_000_000).toISOString());
    expect(Object.keys(o.sections)).toEqual(["shop", "counts", "orders_7d", "unfulfilled", "low_stock", "live_theme", "locations"]);
    for (const s of Object.values<any>(o.sections)) expect(s.ok).toBe(true);
    expect(o.sections.counts.data.customers).toEqual({ count: 40, atLeast: true });
    expect(o.sections.orders_7d.data).toMatchObject({ orders: 2, grossSales: 30.75, currency: "USD" });
    expect(o.sections.unfulfilled.data).toEqual({ count: 4 });
    expect(o.sections.live_theme.data.name).toBe("Dawn");
    const ordersCall = calls.find((c) => c.body.query.includes("OverviewOrders7d"))!;
    expect(ordersCall.body.variables.q).toBe(`created_at:>=${new Date(1_800_000_000_000 - 7 * 86_400_000).toISOString()}`);
  });
  it("a failing section never fails the call; scope errors become missing_scope with a hint", async () => {
    const { ctx } = fakeCtx((_u, init) => {
      const name = opName(JSON.parse(init.body as string).query);
      if (name === "OverviewOrders7d") return json({ data: null, errors: [{ message: "Access denied for orders field. Required access: `read_orders` access scope.", extensions: { code: "ACCESS_DENIED" } }] });
      if (name === "OverviewLocations") return new Response("boom", { status: 401 });
      if (name === "OverviewTheme") return new Response("{}", { status: 423 });
      if (name === "OverviewCounts") return json({ data: { products: { count: 1, precision: "EXACT" }, collections: null, customers: null, orders: null }, errors: [{ message: "Access denied for customersCount field. Required access: `read_customers` access scope.", extensions: { code: "ACCESS_DENIED" } }] });
      return json({ data: okBodies[name] });
    });
    const o: any = await storeOverview(ctx, binding());
    expect(o.sections.orders_7d).toMatchObject({ ok: false, missing_scope: "read_orders" });
    expect(o.sections.orders_7d.hint).toMatch(/read_orders/);
    expect(o.sections.locations.ok).toBe(false); expect(o.sections.locations.error).toMatch(/UNAUTHORIZED/);
    expect(o.sections.live_theme.ok).toBe(false);
    expect(o.sections.counts).toMatchObject({ ok: true, partial: true, missing_scope: "read_customers" });
    expect(o.sections.counts.data.products).toEqual({ count: 1 });
    expect(o.sections.shop.ok).toBe(true); expect(o.sections.unfulfilled.ok).toBe(true);
  });
});

// ---------------------------------------------------------------- bulk
describe("bulk", () => {
  const Q = "{ products { edges { node { id variants { edges { node { id sku } } } } } } }";
  const GOOGLE = "https://storage.googleapis.com/bulk/result.jsonl";
  const jsonl = (n: number) => Array.from({ length: n }, (_, i) => JSON.stringify(i % 2 ? { id: `v${i}`, __parentId: "p0" } : { id: `p${i}` })).join("\n") + "\n";
  const opBody = (o: Record<string, unknown>) => ({ id: "gid://shopify/BulkOperation/1", status: "RUNNING", objectCount: "0", rootObjectCount: "0", url: null, partialDataUrl: null, errorCode: null, ...o });
  const opName = (q: string) => q.match(/(?:query|mutation) (\w+)/)![1]!;

  function handler(over: { run?: unknown; current?: Array<Record<string, unknown> | null>; file?: string; byId?: unknown }) {
    let cur = 0;
    return (url: string, init: RequestInit): Response => {
      if (url.startsWith("https://storage.googleapis.com")) return new Response(over.file ?? "", { status: 200 });
      const body = JSON.parse(init.body as string);
      switch (opName(body.query)) {
        case "BulkRun": return json({ data: { bulkOperationRunQuery: over.run ?? { bulkOperation: { id: "gid://shopify/BulkOperation/1", status: "CREATED" }, userErrors: [] } } });
        case "BulkCurrent": { const list = over.current ?? []; const v = list[Math.min(cur++, list.length - 1)]; return json({ data: { currentBulkOperation: v ?? null } }); }
        case "BulkById": return json({ data: { bulkOperation: over.byId ?? null } });
      }
      throw new Error("unexpected " + body.query);
    };
  }
  const advancing = (clock: { t: number }) => ({ sleep: async (ms: number) => { clock.t += ms; } });

  it("happy path: starts, polls, downloads rows with __parentId, no auth header on the file URL", async () => {
    const clock = { t: 0 };
    const { ctx, calls } = fakeCtx(handler({ current: [opBody({ status: "RUNNING" }), opBody({ status: "COMPLETED", objectCount: "4", rootObjectCount: "2", url: GOOGLE })], file: jsonl(4) }), clock);
    const r: any = await bulkQuery(ctx, binding(), { query: Q }, advancing(clock));
    expect(r).toMatchObject({ status: "COMPLETED", operation_id: "gid://shopify/BulkOperation/1", objectCount: 4, rootObjectCount: 2, truncated: false });
    expect(r.rows).toHaveLength(4); expect(r.rows[1]).toEqual({ id: "v1", __parentId: "p0" });
    const dl = calls.find((c) => c.url === GOOGLE)!;
    expect(JSON.stringify(dl.init.headers ?? {})).not.toMatch(/token/i);
    expect(calls[0]!.body.variables.q).toBe(Q);
    expect(calls[0]!.body.query).toContain("bulkOperationRunQuery");
    expect(calls.some((c) => c.body?.query?.includes("bulkOperationRunMutation"))).toBe(false);
  });
  it("rejects mutations and bad documents without calling Shopify", async () => {
    const { ctx, calls } = fakeCtx(handler({}));
    await expect(bulkQuery(ctx, binding(), { query: "mutation { tagsAdd(id:\"x\", tags:[]) { node { id } } }" })).rejects.toMatchObject({ code: "BULK_READ_ONLY" });
    await expect(bulkQuery(ctx, binding(), { query: "{ products {" })).rejects.toMatchObject({ code: "GRAPHQL_PARSE" });
    await expect(bulkQuery(ctx, binding(), { query: "{ __schema { types { name } } }" })).rejects.toThrow(/Introspection/);
    expect(calls).toHaveLength(0);
  });
  it("returns userErrors from a rejected start", async () => {
    const { ctx } = fakeCtx(handler({ run: { bulkOperation: null, userErrors: [{ field: ["query"], message: "Bulk queries must contain at least one connection.", code: "INVALID" }] } }));
    const r: any = await bulkQuery(ctx, binding(), { query: Q });
    expect(r.status).toBe("REJECTED"); expect(r.user_errors[0].message).toMatch(/connection/);
  });
  it("resumes the running operation when one is already in progress", async () => {
    const clock = { t: 0 };
    const run = { bulkOperation: null, userErrors: [{ field: null, message: "A bulk query operation for this app and shop is already in progress: gid://shopify/BulkOperation/77.", code: "OPERATION_IN_PROGRESS" }] };
    const { ctx } = fakeCtx(handler({ run, current: [opBody({ id: "gid://shopify/BulkOperation/77", status: "RUNNING" }), opBody({ id: "gid://shopify/BulkOperation/77", status: "COMPLETED", objectCount: "2", url: GOOGLE })], file: jsonl(2) }), clock);
    const r: any = await bulkQuery(ctx, binding(), { query: Q }, advancing(clock));
    expect(r).toMatchObject({ status: "COMPLETED", operation_id: "gid://shopify/BulkOperation/77", resumed: true });
    expect(r.rows).toHaveLength(2);
  });
  it("resume=<id> polls that operation (falls back to bulkOperation(id) when another is current)", async () => {
    const { ctx, calls } = fakeCtx(handler({ current: [opBody({ id: "gid://shopify/BulkOperation/other", status: "RUNNING" })], byId: opBody({ id: "gid://shopify/BulkOperation/5", status: "COMPLETED", objectCount: "1", url: GOOGLE }), file: jsonl(1) }));
    const r: any = await bulkQuery(ctx, binding(), { query: "", resume: "gid://shopify/BulkOperation/5" });
    expect(r.status).toBe("COMPLETED"); expect(r.operation_id).toBe("gid://shopify/BulkOperation/5"); expect(r.rows).toHaveLength(1);
    expect(calls.some((c) => c.body?.query?.includes("bulkOperationRunQuery"))).toBe(false);
  });
  it("still running at the deadline returns RUNNING with the operation id", async () => {
    const clock = { t: 0 };
    const { ctx } = fakeCtx(handler({ current: [opBody({ status: "RUNNING" })] }), clock);
    const r: any = await bulkQuery(ctx, binding(), { query: Q, wait_s: 3 }, advancing(clock));
    expect(r).toMatchObject({ status: "RUNNING", operation_id: "gid://shopify/BulkOperation/1" });
    expect(r.rows).toEqual([]);
    expect(clock.t).toBeLessThanOrEqual(3000);
  });
  it("caps rows at max_rows and flags truncated (default 2000, hard max 10000)", async () => {
    const op = opBody({ status: "COMPLETED", objectCount: "5000", url: GOOGLE });
    const a = await bulkQuery(fakeCtx(handler({ current: [op], file: jsonl(5000) })).ctx, binding(), { query: Q, max_rows: 100 }) as any;
    expect(a.rows).toHaveLength(100); expect(a.truncated).toBe(true);
    const d = await bulkQuery(fakeCtx(handler({ current: [op], file: jsonl(5000) })).ctx, binding(), { query: Q }) as any;
    expect(d.rows).toHaveLength(2000); expect(d.truncated).toBe(true);
    const big = await bulkQuery(fakeCtx(handler({ current: [op], file: jsonl(12_000) })).ctx, binding(), { query: Q, max_rows: 999_999 }) as any;
    expect(big.rows).toHaveLength(10_000); expect(big.truncated).toBe(true);
    const exact = await bulkQuery(fakeCtx(handler({ current: [op], file: jsonl(100) })).ctx, binding(), { query: Q, max_rows: 100 }) as any;
    expect(exact.rows).toHaveLength(100); expect(exact.truncated).toBe(false);
  });
  it("failed operations report the error code, and partial data when Shopify offers it", async () => {
    const f = await bulkQuery(fakeCtx(handler({ current: [opBody({ status: "FAILED", errorCode: "TIMEOUT" })] })).ctx, binding(), { query: Q }) as any;
    expect(f).toMatchObject({ status: "FAILED", error_code: "TIMEOUT", rows: [] });
    const p = await bulkQuery(fakeCtx(handler({ current: [opBody({ status: "FAILED", errorCode: "TIMEOUT", partialDataUrl: GOOGLE })], file: jsonl(3) })).ctx, binding(), { query: Q }) as any;
    expect(p).toMatchObject({ status: "FAILED", partial: true }); expect(p.rows).toHaveLength(3);
  });
  it("a completed operation with no results (null url) returns no rows", async () => {
    const r: any = await bulkQuery(fakeCtx(handler({ current: [opBody({ status: "COMPLETED", objectCount: "0", url: null })] })).ctx, binding(), { query: Q });
    expect(r).toMatchObject({ status: "COMPLETED", rows: [], truncated: false });
  });
});
