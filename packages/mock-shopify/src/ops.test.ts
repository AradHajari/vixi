import { describe, expect, it } from "vitest";
import { createMockShopify } from "./index.js";
import { gql, gqlBody, makeMock, NOW } from "./test-utils.js";

const RUN = `mutation($q: String!) { bulkOperationRunQuery(query: $q) { bulkOperation { id status type } userErrors { field message code } } }`;
const CURRENT = `{ currentBulkOperation { id status url objectCount rootObjectCount fileSize errorCode type query } }`;

async function runBulk(m: ReturnType<typeof makeMock>, query: string) {
  const r = await gql(m, RUN, { q: query });
  expect(r.bulkOperationRunQuery.userErrors).toEqual([]);
  let cur = (await gql(m, CURRENT)).currentBulkOperation;
  for (let i = 0; i < 10 && !["COMPLETED", "FAILED"].includes(cur.status); i++) cur = (await gql(m, CURRENT)).currentBulkOperation;
  return { op: r.bulkOperationRunQuery.bulkOperation, cur };
}
const lines = async (m: ReturnType<typeof makeMock>, url: string) => (await (await m.fetch(url)).text()).trim().split("\n").map((l) => JSON.parse(l));

describe("bulk operations", () => {
  it("runs a nested products/variants query and serves JSONL with __parentId", async () => {
    const m = makeMock();
    const { op, cur } = await runBulk(m, `{ products { edges { node { id title variants { edges { node { id sku price } } } } } } }`);
    expect(op).toMatchObject({ status: "CREATED", type: "QUERY" });
    expect(cur.status).toBe("COMPLETED");
    expect(cur.url).toMatch(/\/__mock\/bulk\/\d+\.jsonl$/);
    expect(cur.rootObjectCount).toBe("30");
    expect(cur.objectCount).toBe("90");
    const rows = await lines(m, cur.url);
    expect(rows).toHaveLength(90);
    expect(Number(cur.fileSize)).toBeGreaterThan(1000);
    const products = rows.filter((r) => !r.__parentId);
    const variants = rows.filter((r) => r.__parentId);
    expect(products).toHaveLength(30);
    expect(variants).toHaveLength(60);
    const ids = new Set(products.map((p) => p.id));
    expect(variants.every((v) => ids.has(v.__parentId) && v.sku)).toBe(true);
    // children follow their parent, like Shopify's output
    expect(rows[0].__parentId).toBeUndefined();
    expect(rows[1].__parentId).toBe(rows[0].id);
    expect(products[0]).not.toHaveProperty("variants");
  });

  it("supports orders with line items and node(id) polling", async () => {
    const m = makeMock();
    const { op } = await runBulk(m, `{ orders(query: "financial_status:paid") { edges { node { id name lineItems { edges { node { id title quantity } } } } } } }`);
    const n = await gql(m, `{ node(id: "${op.id}") { ... on BulkOperation { id status objectCount url } } }`);
    expect(n.node.status).toBe("COMPLETED");
    const rows = await lines(m, n.node.url);
    expect(rows.filter((r) => r.title).every((r) => String(r.__parentId).includes("/Order/"))).toBe(true);
    expect(rows.filter((r) => r.name).length).toBeGreaterThan(20);
  });

  it("reports RUNNING for the configured number of polls", async () => {
    const m = makeMock({ bulkPolls: 3 });
    await gql(m, RUN, { q: `{ products { edges { node { id } } } }` });
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) seen.push((await gql(m, CURRENT)).currentBulkOperation.status);
    expect(seen).toEqual(["RUNNING", "RUNNING", "RUNNING", "COMPLETED", "COMPLETED"]);
  });

  it("refuses a second concurrent query and invalid or connection-less queries", async () => {
    const m = makeMock({ bulkPolls: 5 });
    const first = await gql(m, RUN, { q: `{ products { edges { node { id } } } }` });
    const second = await gql(m, RUN, { q: `{ customers { edges { node { id } } } }` });
    expect(second.bulkOperationRunQuery.userErrors[0]).toMatchObject({ code: "OPERATION_IN_PROGRESS" });
    expect(second.bulkOperationRunQuery.userErrors[0].message).toContain(first.bulkOperationRunQuery.bulkOperation.id);
    const cancel = await gql(m, `mutation { bulkOperationCancel(id: "${first.bulkOperationRunQuery.bulkOperation.id}") { bulkOperation { status } } }`);
    expect(cancel.bulkOperationCancel.bulkOperation.status).toBe("CANCELED");
    const none = await gql(m, RUN, { q: `{ shop { name } }` });
    expect(none.bulkOperationRunQuery.userErrors[0].message).toBe("Bulk queries must contain at least one connection.");
    const bad = await gql(m, RUN, { q: `{ products { edges { node { nope } } } }` });
    expect(bad.bulkOperationRunQuery.userErrors[0].code).toBe("INVALID");
    const parse = await gql(m, RUN, { q: `{ products {` });
    expect(parse.bulkOperationRunQuery.userErrors[0].message).toMatch(/Parse error/);
  });

  it("fails with ACCESS_DENIED when the inner query needs a missing scope", async () => {
    const m = makeMock({ scopes: ["read_products"] });
    const { cur } = await runBulk(m, `{ orders { edges { node { id } } } }`);
    expect(cur.status).toBe("FAILED");
    expect(cur.errorCode).toBe("ACCESS_DENIED");
    expect(cur.url).toBeNull();
  });

  it("an empty result completes without a url", async () => {
    const m = makeMock();
    const { cur } = await runBulk(m, `{ products(query: "title:doesnotexist") { edges { node { id } } } }`);
    expect(cur).toMatchObject({ status: "COMPLETED", url: null, objectCount: "0" });
  });

  it("bulkOperations lists past operations", async () => {
    const m = makeMock();
    await runBulk(m, `{ products { edges { node { id } } } }`);
    await runBulk(m, `{ customers { edges { node { id } } } }`);
    const d = await gql(m, `{ bulkOperations(first: 5, reverse: true) { nodes { status query } } }`);
    expect(d.bulkOperations.nodes).toHaveLength(2);
    expect(d.bulkOperations.nodes[0].query).toContain("customers");
  });
});

describe("ShopifyQL", () => {
  const Q = (s: string) => `{ shopifyqlQuery(query: ${JSON.stringify(s)}) { parseErrors tableData { columns { name dataType displayName } rows } } }`;

  it("totals sales by day from the real orders", async () => {
    const m = makeMock();
    const d = (await gql(m, Q("FROM sales SHOW total_sales, orders GROUP BY day SINCE -45d"))).shopifyqlQuery;
    expect(d.parseErrors).toEqual([]);
    expect(d.tableData.columns.map((c: any) => [c.name, c.dataType])).toEqual([["day", "DAY_TIMESTAMP"], ["total_sales", "MONEY"], ["orders", "INTEGER"]]);
    const orders = (await gql(m, `{ orders(first: 100, query: "status:open OR status:closed") { nodes { totalPriceSet { shopMoney { amount } } } } }`)).orders.nodes;
    const totalRows = d.tableData.rows.reduce((s: number, r: any) => s + Number(r.orders), 0);
    expect(totalRows).toBe(49); // 50 seeded orders minus the cancelled one
    const sum = d.tableData.rows.reduce((s: number, r: any) => s + Number(r.total_sales), 0);
    expect(sum).toBeGreaterThan(0);
    expect(orders.length).toBeGreaterThan(40);
  });

  it("returns a single row without GROUP BY and respects the window", async () => {
    const m = makeMock();
    const wide = (await gql(m, Q("FROM sales SHOW orders, average_order_value SINCE -45d"))).shopifyqlQuery.tableData.rows;
    const narrow = (await gql(m, Q("FROM sales SHOW orders SINCE -7d"))).shopifyqlQuery.tableData.rows;
    expect(wide).toHaveLength(1);
    expect(Number(wide[0].orders)).toBeGreaterThan(Number(narrow[0].orders));
    expect(Number(wide[0].average_order_value)).toBeGreaterThan(10);
  });

  it("ranks products by net_items_sold with ORDER BY and LIMIT", async () => {
    const m = makeMock();
    const rows = (await gql(m, Q("FROM sales SHOW net_items_sold, gross_sales GROUP BY product_title SINCE -45d ORDER BY net_items_sold DESC LIMIT 5"))).shopifyqlQuery.tableData.rows;
    expect(rows).toHaveLength(5);
    const q = rows.map((r: any) => Number(r.net_items_sold));
    expect(q).toEqual([...q].sort((a, b) => b - a));
    expect(rows[0].product_title).toBeTruthy();
  });

  it("answers sessions with a conversion rate", async () => {
    const m = makeMock();
    const d = (await gql(m, Q("FROM sessions SHOW sessions, conversion_rate GROUP BY day SINCE -7d"))).shopifyqlQuery;
    expect(d.parseErrors).toEqual([]);
    expect(d.tableData.columns[2]).toMatchObject({ name: "conversion_rate", dataType: "PERCENT" });
    expect(d.tableData.rows.length).toBeGreaterThanOrEqual(7);
  });

  it("returns parse errors in the response, not GraphQL errors", async () => {
    const m = makeMock();
    for (const q of ["SELECT * FROM sales", "FROM sales", "FROM sales SHOW bogus_metric", "FROM nothing SHOW x", "FROM sales SHOW orders GROUP BY nonsense"]) {
      const b = await gqlBody(m, Q(q));
      expect(b.errors).toBeUndefined();
      expect(b.data.shopifyqlQuery.tableData).toBeNull();
      expect(b.data.shopifyqlQuery.parseErrors[0]).toMatch(/Parse error/);
    }
  });

  it("needs read_reports", async () => {
    const m = makeMock({ scopes: ["read_products"] });
    const b = await gqlBody(m, Q("FROM sales SHOW orders"));
    expect(b.errors[0].message).toContain("`read_reports`");
  });
});

describe("time handling", () => {
  it("uses the injected clock for stamps and statuses", async () => {
    let t = NOW;
    const m = createMockShopify({ seed: "demo", now: () => t });
    const created = await gql(m, `mutation { pageCreate(page: { title: "Clocked" }) { page { createdAt updatedAt } } }`);
    expect(created.pageCreate.page.createdAt).toBe("2026-10-19T12:00:00Z");
    t = NOW + 3_600_000;
    const id = (await gql(m, `{ pages(first: 1, query: "title:Clocked") { nodes { id } } }`)).pages.nodes[0].id;
    const u = await gql(m, `mutation { pageUpdate(id: "${id}", page: { title: "Clocked 2" }) { page { createdAt updatedAt } } }`);
    expect(u.pageUpdate.page).toEqual({ createdAt: "2026-10-19T12:00:00Z", updatedAt: "2026-10-19T13:00:00Z" });
    // a discount that ends in the future flips to EXPIRED when the clock passes it
    await gql(m, `mutation { discountCodeBasicCreate(basicCodeDiscount: { title: "Flash", code: "FLASH", startsAt: "2026-10-19T00:00:00Z", endsAt: "2026-10-19T18:00:00Z", customerGets: { value: { percentage: 0.5 }, items: { all: true } } }) { userErrors { message } } }`);
    const status = async () => (await gql(m, `{ codeDiscountNodeByCode(code: "FLASH") { codeDiscount { ... on DiscountCodeBasic { status } } } }`)).codeDiscountNodeByCode.codeDiscount.status;
    expect(await status()).toBe("ACTIVE");
    t = NOW + 10 * 3_600_000;
    expect(await status()).toBe("EXPIRED");
  });
});
