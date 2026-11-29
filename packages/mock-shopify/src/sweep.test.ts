import { getNamedType, isEnumType, isNonNullType, isObjectType, isScalarType } from "graphql";
import { describe, expect, it } from "vitest";
import { getSchema } from "./schema.js";
import { gqlBody, makeMock } from "./test-utils.js";

// Selects every leaf field (scalar/enum, no required args) of a type on a real record: nothing may error.
function leafSelection(typeName: string): string {
  const t = getSchema().getType(typeName);
  if (!isObjectType(t)) throw new Error(typeName);
  return Object.values(t.getFields())
    .filter((f) => (isScalarType(getNamedType(f.type)) || isEnumType(getNamedType(f.type))) && f.args.every((a) => !isNonNullType(a.type) || a.defaultValue !== undefined))
    .map((f) => f.name)
    .join(" ");
}

const ROOTS: Array<[string, string]> = [
  ["Product", "products"], ["ProductVariant", "productVariants"], ["Collection", "collections"], ["Order", "orders"], ["Customer", "customers"], ["DraftOrder", "draftOrders"],
  ["Location", "locations"], ["Page", "pages"], ["Blog", "blogs"], ["Article", "articles"], ["Menu", "menus"], ["UrlRedirect", "urlRedirects"], ["Market", "markets"],
  ["Segment", "segments"], ["GiftCard", "giftCards"], ["InventoryItem", "inventoryItems"],
];

describe("every scalar field of the main types resolves on real records", () => {
  const m = makeMock();
  // one draft order and gift card exist only after creation in some seeds; make sure there is one of each
  m.store.put("draftOrders", { __typename: "DraftOrder", id: "gid://shopify/DraftOrder/1", name: "#D1", number: 1, status: "OPEN", createdAt: m.store.stamp(), updatedAt: m.store.stamp(), currencyCode: "USD", lineItems: [], tags: [], taxRate: 0, shippingPrice: 0, discountTotal: 0 });
  m.store.recomputeDraft(m.store.get("draftOrders", "gid://shopify/DraftOrder/1")!);
  for (const [type, root] of ROOTS) {
    it(`${type}`, async () => {
      const b = await gqlBody(m, `{ ${root}(first: 3) { nodes { ${leafSelection(type)} } } }`);
      expect(b.errors, JSON.stringify(b.errors?.slice(0, 3))).toBeUndefined();
      expect(b.data[root].nodes.length).toBeGreaterThan(0);
    });
  }

  it("Shop and the store-overview style queries", async () => {
    const b = await gqlBody(m, `{ shop { ${leafSelection("Shop")} } }`);
    expect(b.errors, JSON.stringify(b.errors?.slice(0, 3))).toBeUndefined();
    const o = await gqlBody(m, `{
      shop { name currencyCode plan { displayName } }
      currentAppInstallation { accessScopes { handle } }
      products: productsCount { count }
      collections: collectionsCount { count }
      customers: customersCount { count }
      orders: ordersCount { count }
      recent: orders(first: 250, query: "created_at:>=2026-10-12") { nodes { createdAt totalPriceSet { shopMoney { amount currencyCode } } } }
      unfulfilled: ordersCount(query: "fulfillment_status:unfulfilled status:open") { count }
      low: productVariants(first: 10, query: "inventory_quantity:<=5") { nodes { sku inventoryQuantity product { title } } }
      themes(first: 5, roles: [MAIN]) { nodes { name role } }
      locations(first: 10) { nodes { name isActive } }
    }`);
    expect(o.errors, JSON.stringify(o.errors?.slice(0, 3))).toBeUndefined();
    expect(o.data.recent.nodes.length).toBeGreaterThan(0);
    expect(o.data.unfulfilled.count).toBeGreaterThan(0);
    expect(o.data.low.nodes.length).toBeGreaterThan(0);
  });
});
