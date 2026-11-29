import { describe, expect, it } from "vitest";
import { gql, gqlBody, makeMock } from "./test-utils.js";

const PRODUCT = `id title handle status vendor productType tags totalInventory hasOnlyDefaultVariant priceRangeV2 { minVariantPrice { amount } maxVariantPrice { amount } }`;

describe("demo seed", () => {
  it("has ~30 products, 60 variants, 5 collections and 2 locations", async () => {
    const m = makeMock();
    const d = await gql(m, "{ productsCount { count } productVariantsCount { count } collectionsCount { count } locations(first: 5) { nodes { name } } }");
    expect(d.productsCount.count).toBe(30);
    expect(d.productVariantsCount.count).toBe(60);
    expect(d.collectionsCount.count).toBe(5);
    expect(d.locations.nodes.map((l: any) => l.name)).toEqual(["Downtown Store", "Main Warehouse"]);
  });

  it("is deterministic for a fixed now", async () => {
    const a = await gql(makeMock(), "{ orders(first: 50) { nodes { name totalPriceSet { shopMoney { amount } } customer { email } } } }");
    const b = await gql(makeMock(), "{ orders(first: 50) { nodes { name totalPriceSet { shopMoney { amount } } customer { email } } } }");
    expect(a).toEqual(b);
    expect(a.orders.nodes).toHaveLength(50);
  });

  it("covers the awkward cases: drafts, archived, no description, no image, out of stock, low stock", async () => {
    const m = makeMock();
    const d = await gql(m, `{
      draft: products(first: 50, query: "status:draft") { nodes { title } }
      archived: products(first: 50, query: "status:archived") { nodes { title } }
      noDesc: products(first: 50, query: "status:active") { nodes { title description mediaCount { count } totalInventory } }
    }`);
    expect(d.draft.nodes.length).toBeGreaterThanOrEqual(2);
    expect(d.archived.nodes.length).toBeGreaterThanOrEqual(1);
    expect(d.noDesc.nodes.some((p: any) => p.description === "")).toBe(true);
    expect(d.noDesc.nodes.some((p: any) => p.mediaCount.count === 0)).toBe(true);
    expect(d.noDesc.nodes.some((p: any) => p.totalInventory === 0)).toBe(true);
    const low = await gql(m, `{ productVariants(first: 100, query: "inventory_quantity:<=5 product_status:active") { nodes { sku inventoryQuantity } } }`);
    expect(low.productVariants.nodes.some((v: any) => v.inventoryQuantity > 0)).toBe(true);
  });

  it("empty seed has a shop, a location and a theme but no products", async () => {
    const m = makeMock({ seed: "empty" });
    const d = await gql(m, "{ shop { name } productsCount { count } locations(first: 3) { nodes { name } } themes(first: 3) { nodes { role } } }");
    expect(d.productsCount.count).toBe(0);
    expect(d.locations.nodes).toHaveLength(1);
    expect(d.themes.nodes[0].role).toBe("MAIN");
  });
});

describe("pagination, filters and sorting", () => {
  it("pages with first/after and reports pageInfo", async () => {
    const m = makeMock();
    const seen: string[] = [];
    let after: string | null = null;
    let pages = 0;
    for (;;) {
      const d: any = await gql(m, "query($after: String) { products(first: 12, after: $after) { edges { cursor node { id } } pageInfo { hasNextPage hasPreviousPage endCursor } } }", { after });
      pages++;
      seen.push(...d.products.edges.map((e: any) => e.node.id));
      if (pages === 1) expect(d.products.pageInfo.hasPreviousPage).toBe(false);
      if (!d.products.pageInfo.hasNextPage) break;
      after = d.products.pageInfo.endCursor;
    }
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(30);
  });

  it("supports last/before and reverse", async () => {
    const m = makeMock();
    const all = (await gql(m, "{ products(first: 30) { nodes { id } } }")).products.nodes.map((n: any) => n.id);
    const rev = (await gql(m, "{ products(first: 3, reverse: true) { nodes { id } } }")).products.nodes.map((n: any) => n.id);
    expect(rev).toEqual([all[29], all[28], all[27]]);
    const last = (await gql(m, "{ products(last: 2) { nodes { id } pageInfo { hasPreviousPage } } }")).products;
    expect(last.nodes.map((n: any) => n.id)).toEqual([all[28], all[29]]);
    expect(last.pageInfo.hasPreviousPage).toBe(true);
  });

  it("filters by status, tag, vendor, title wildcard and combined terms", async () => {
    const m = makeMock();
    const active = (await gql(m, `{ products(first: 50, query: "status:active") { nodes { status } } }`)).products.nodes;
    expect(active.length).toBeGreaterThan(20);
    expect(active.every((p: any) => p.status === "ACTIVE")).toBe(true);
    const sale = (await gql(m, `{ products(first: 50, query: "tag:sale") { nodes { tags } } }`)).products.nodes;
    expect(sale.length).toBeGreaterThan(3);
    expect(sale.every((p: any) => p.tags.includes("sale"))).toBe(true);
    const wild = (await gql(m, `{ products(first: 50, query: "title:*mug*") { nodes { title } } }`)).products.nodes.map((p: any) => p.title);
    expect(wild.sort()).toEqual(["Camp Mug", "Stoneware Mug"]);
    const combo = (await gql(m, `{ products(first: 50, query: "vendor:'Peak Supply' AND status:active -tag:sale") { nodes { vendor tags status } } }`)).products.nodes;
    expect(combo.length).toBeGreaterThan(0);
    expect(combo.every((p: any) => p.vendor === "Peak Supply" && !p.tags.includes("sale"))).toBe(true);
    const or = (await gql(m, `{ products(first: 50, query: "tag:gift OR tag:bundle") { nodes { tags } } }`)).products.nodes;
    expect(or.every((p: any) => p.tags.includes("gift") || p.tags.includes("bundle"))).toBe(true);
  });

  it("filters by sku and created_at ranges", async () => {
    const m = makeMock();
    const sku = (await gql(m, `{ productVariants(first: 5, query: "sku:CLASSI-M") { nodes { sku product { title } } } }`)).productVariants.nodes;
    expect(sku).toHaveLength(1);
    expect(sku[0].product.title).toBe("Classic Tee");
    const bySku = (await gql(m, `{ products(first: 5, query: "sku:CLASSI-M") { nodes { title } } }`)).products.nodes;
    expect(bySku.map((p: any) => p.title)).toEqual(["Classic Tee"]);
    const recent = (await gql(m, `{ products(first: 50, query: "created_at:>=2026-06-01") { nodes { createdAt } } }`)).products.nodes;
    const old = (await gql(m, `{ products(first: 50, query: "created_at:<2026-06-01") { nodes { createdAt } } }`)).products.nodes;
    expect(recent.length + old.length).toBe(30);
    expect(recent.every((p: any) => p.createdAt >= "2026-06-01")).toBe(true);
    const orders = (await gql(m, `{ orders(first: 50, query: "created_at:>=2026-10-10") { nodes { createdAt } } }`)).orders.nodes;
    expect(orders.length).toBeGreaterThan(5);
    expect(orders.every((o: any) => o.createdAt >= "2026-10-10")).toBe(true);
  });

  it("sorts by title and inventory total, descending with reverse", async () => {
    const m = makeMock();
    const titles = (await gql(m, "{ products(first: 30, sortKey: TITLE) { nodes { title } } }")).products.nodes.map((p: any) => p.title);
    expect(titles).toEqual([...titles].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    const inv = (await gql(m, "{ products(first: 30, sortKey: INVENTORY_TOTAL, reverse: true) { nodes { totalInventory } } }")).products.nodes.map((p: any) => p.totalInventory);
    expect(inv).toEqual([...inv].sort((a, b) => b - a));
  });
});

describe("product round trip", () => {
  it("create -> read -> update -> read -> delete", async () => {
    const m = makeMock();
    const c = await gql(m, `mutation { productCreate(product: { title: "Test Hat", vendor: "Acme", productType: "Hat", tags: ["b", "a"], descriptionHtml: "<p>Nice</p>", status: DRAFT }) { product { ${PRODUCT} variants(first: 3) { nodes { id title price } } } userErrors { field message } } }`);
    expect(c.productCreate.userErrors).toEqual([]);
    const p = c.productCreate.product;
    expect(p).toMatchObject({ title: "Test Hat", handle: "test-hat", status: "DRAFT", tags: ["a", "b"], hasOnlyDefaultVariant: true });
    expect(p.variants.nodes[0]).toMatchObject({ title: "Default Title", price: "0.00" });
    const r1 = await gql(m, `{ product(id: "${p.id}") { title descriptionHtml description } }`);
    expect(r1.product).toMatchObject({ title: "Test Hat", descriptionHtml: "<p>Nice</p>", description: "Nice" });
    const u = await gql(m, `mutation { productUpdate(product: { id: "${p.id}", title: "Test Cap", status: ACTIVE, tags: ["z"] }) { product { title status tags handle } userErrors { message } } }`);
    expect(u.productUpdate.product).toMatchObject({ title: "Test Cap", status: "ACTIVE", tags: ["z"], handle: "test-hat" });
    expect((await gql(m, `{ product(id: "${p.id}") { title } }`)).product.title).toBe("Test Cap");
    const del = await gql(m, `mutation { productDelete(input: { id: "${p.id}" }) { deletedProductId userErrors { message } } }`);
    expect(del.productDelete.deletedProductId).toBe(p.id);
    expect((await gql(m, `{ product(id: "${p.id}") { id } }`)).product).toBeNull();
    expect((await gql(m, "{ productsCount { count } }")).productsCount.count).toBe(30);
  });

  it("validates like Shopify: blank title, unknown id, bad price", async () => {
    const m = makeMock();
    const blank = await gql(m, `mutation { productCreate(product: { title: "  " }) { product { id } userErrors { field message } } }`);
    expect(blank.productCreate.product).toBeNull();
    expect(blank.productCreate.userErrors[0]).toMatchObject({ field: ["title"], message: "Title can't be blank" });
    const unknown = await gql(m, `mutation { productUpdate(product: { id: "gid://shopify/Product/999", title: "x" }) { product { id } userErrors { field message } } }`);
    expect(unknown.productUpdate.userErrors[0]).toMatchObject({ field: ["id"], message: "Product does not exist" });
    const del = await gql(m, `mutation { productDelete(input: { id: "gid://shopify/Product/999" }) { deletedProductId userErrors { message } } }`);
    expect(del.productDelete.userErrors[0].message).toBe("Product does not exist");
    const id = (await gql(m, "{ products(first: 1) { nodes { id variants(first: 1) { nodes { id } } } } }")).products.nodes[0];
    const neg = await gql(m, `mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $p, variants: $v) { productVariants { id } userErrors { field message code } } }`, { p: id.id, v: [{ id: id.variants.nodes[0].id, price: "-5.00" }] });
    expect(neg.productVariantsBulkUpdate.productVariants).toBeNull();
    expect(neg.productVariantsBulkUpdate.userErrors[0]).toMatchObject({ field: ["variants", "0", "price"], message: "Price must be greater than or equal to 0" });
  });

  it("generates unique handles", async () => {
    const m = makeMock();
    const mk = () => gql(m, `mutation { productCreate(product: { title: "Classic Tee" }) { product { handle } } }`);
    expect((await mk()).productCreate.product.handle).toBe("classic-tee-1");
    expect((await mk()).productCreate.product.handle).toBe("classic-tee-2");
  });

  it("productSet upserts a product with options and variants and replaces the variant set", async () => {
    const m = makeMock({ seed: "empty" });
    const loc = (await gql(m, "{ locations(first: 1) { nodes { id } } }")).locations.nodes[0].id;
    const input = (price: string, sizes: string[]) => ({
      title: "Set Tee", productOptions: [{ name: "Size", values: sizes.map((name) => ({ name })) }],
      variants: sizes.map((s) => ({ optionValues: [{ optionName: "Size", name: s }], price, sku: `SET-${s}`, inventoryQuantities: [{ locationId: loc, name: "available", quantity: 7 }] })),
    });
    const q = `mutation($input: ProductSetInput!, $id: ID) { productSet(input: $input, identifier: { id: $id }) { product { id title totalInventory variants(first: 10) { nodes { sku price inventoryQuantity selectedOptions { name value } } } } userErrors { field message } } }`;
    const a = await gql(m, q, { input: input("10.00", ["S", "M"]) });
    expect(a.productSet.userErrors).toEqual([]);
    expect(a.productSet.product.variants.nodes.map((v: any) => v.sku)).toEqual(["SET-S", "SET-M"]);
    expect(a.productSet.product.totalInventory).toBe(14);
    const b = await gql(m, q, { id: a.productSet.product.id, input: input("12.50", ["M", "L"]) });
    const nodes = b.productSet.product.variants.nodes;
    expect(nodes.map((v: any) => v.sku)).toEqual(["SET-M", "SET-L"]);
    expect(nodes.every((v: any) => v.price === "12.50")).toBe(true);
    expect((await gql(m, "{ productsCount { count } }")).productsCount.count).toBe(1);
  });
});

describe("variants", () => {
  it("bulk create (replacing the default variant) -> update -> delete", async () => {
    const m = makeMock({ seed: "empty" });
    const p = (await gql(m, `mutation { productCreate(product: { title: "Shirt" }) { product { id variants(first: 5) { nodes { id title } } } } }`)).productCreate.product;
    expect(p.variants.nodes).toHaveLength(1);
    const created = await gql(m, `mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkCreate(productId: $p, variants: $v, strategy: REMOVE_STANDALONE_VARIANT) { productVariants { id title price compareAtPrice sku selectedOptions { name value } } userErrors { field message code } } }`, {
      p: p.id, v: [
        { optionValues: [{ optionName: "Size", name: "M" }], price: "20.00", compareAtPrice: "25.00", inventoryItem: { sku: "SH-M", tracked: true } },
        { optionValues: [{ optionName: "Size", name: "L" }], price: "22.00", inventoryItem: { sku: "SH-L" } },
      ],
    });
    expect(created.productVariantsBulkCreate.userErrors).toEqual([]);
    expect(created.productVariantsBulkCreate.productVariants.map((v: any) => v.sku)).toEqual(["SH-M", "SH-L"]);
    const list = async () => (await gql(m, `{ product(id: "${p.id}") { hasOnlyDefaultVariant priceRangeV2 { minVariantPrice { amount } maxVariantPrice { amount } } options(first: 3) { name values } variants(first: 10) { nodes { id sku price } } } }`)).product;
    let cur = await list();
    expect(cur.variants.nodes).toHaveLength(2);
    expect(cur.hasOnlyDefaultVariant).toBe(false);
    expect(cur.priceRangeV2.maxVariantPrice.amount).toBe("22.00");
    expect(cur.options[0].name).toBe("Size");
    const dup = await gql(m, `mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkCreate(productId: $p, variants: $v) { productVariants { id } userErrors { code message } } }`, { p: p.id, v: [{ optionValues: [{ optionName: "Size", name: "M" }], price: "1.00" }] });
    expect(dup.productVariantsBulkCreate.userErrors[0].code).toBe("VARIANT_ALREADY_EXISTS");
    const upd = await gql(m, `mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $p, variants: $v) { productVariants { sku price compareAtPrice } userErrors { message } } }`, {
      p: p.id, v: [{ id: cur.variants.nodes[0].id, price: "18.00", compareAtPrice: null, inventoryItem: { sku: "SH-M2" } }],
    });
    expect(upd.productVariantsBulkUpdate.productVariants[0]).toEqual({ sku: "SH-M2", price: "18.00", compareAtPrice: null });
    const del = await gql(m, `mutation($p: ID!, $ids: [ID!]!) { productVariantsBulkDelete(productId: $p, variantsIds: $ids) { product { id } userErrors { message } } }`, { p: p.id, ids: [cur.variants.nodes[1].id] });
    expect(del.productVariantsBulkDelete.userErrors).toEqual([]);
    cur = await list();
    expect(cur.variants.nodes.map((v: any) => v.sku)).toEqual(["SH-M2"]);
    const last = await gql(m, `mutation($p: ID!, $ids: [ID!]!) { productVariantsBulkDelete(productId: $p, variantsIds: $ids) { userErrors { code } } }`, { p: p.id, ids: [cur.variants.nodes[0].id] });
    expect(last.productVariantsBulkDelete.userErrors[0].code).toBe("CANNOT_DELETE_LAST_VARIANT");
  });

  it("rejects variant updates for variants of another product", async () => {
    const m = makeMock();
    const [a, b] = (await gql(m, "{ products(first: 2) { nodes { id variants(first: 1) { nodes { id } } } } }")).products.nodes;
    const r = await gql(m, `mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $p, variants: $v) { userErrors { field message code } } }`, { p: a.id, v: [{ id: b.variants.nodes[0].id, price: "1.00" }] });
    expect(r.productVariantsBulkUpdate.userErrors[0]).toMatchObject({ field: ["variants", "0", "id"], code: "PRODUCT_VARIANT_DOES_NOT_EXIST" });
  });
});

describe("collections", () => {
  it("create -> addProducts -> update -> read -> delete, with manual and smart membership", async () => {
    const m = makeMock();
    const ids = (await gql(m, "{ products(first: 3) { nodes { id } } }")).products.nodes.map((p: any) => p.id);
    const c = (await gql(m, `mutation { collectionCreate(input: { title: "Picks", descriptionHtml: "<p>x</p>" }) { collection { id handle productsCount { count } } userErrors { message } } }`)).collectionCreate.collection;
    expect(c).toMatchObject({ handle: "picks", productsCount: { count: 0 } });
    const add = await gql(m, `mutation($id: ID!, $p: [ID!]!) { collectionAddProducts(id: $id, productIds: $p) { collection { productsCount { count } products(first: 5) { nodes { id } } } userErrors { message } } }`, { id: c.id, p: ids });
    expect(add.collectionAddProducts.collection.productsCount.count).toBe(3);
    const withCols = await gql(m, `{ product(id: "${ids[0]}") { collections(first: 10) { nodes { title } } inCollection(id: "${c.id}") } }`);
    expect(withCols.product.inCollection).toBe(true);
    expect(withCols.product.collections.nodes.map((x: any) => x.title)).toContain("Picks");
    const upd = await gql(m, `mutation { collectionUpdate(input: { id: "${c.id}", title: "Top Picks" }) { collection { title handle } userErrors { message } } }`);
    expect(upd.collectionUpdate.collection.title).toBe("Top Picks");
    const smart = (await gql(m, `{ collections(first: 10, query: "title:'On Sale'") { nodes { title productsCount { count } products(first: 50) { nodes { tags } } } } }`)).collections.nodes[0];
    expect(smart.productsCount.count).toBeGreaterThan(3);
    expect(smart.products.nodes.every((p: any) => p.tags.includes("sale"))).toBe(true);
    const bad = await gql(m, `mutation($id: ID!) { collectionAddProducts(id: $id, productIds: ["${ids[0]}"]) { userErrors { message } } }`, { id: smart ? (await gql(m, `{ collections(first: 1, query: "title:'On Sale'") { nodes { id } } }`)).collections.nodes[0].id : "" });
    expect(bad.collectionAddProducts.userErrors[0].message).toMatch(/smart collection/);
    const blank = await gql(m, `mutation { collectionCreate(input: { title: "" }) { collection { id } userErrors { field message } } }`);
    expect(blank.collectionCreate.userErrors[0]).toMatchObject({ field: ["title"], message: "Title can't be blank" });
    const del = await gql(m, `mutation { collectionDelete(input: { id: "${c.id}" }) { deletedCollectionId } }`);
    expect(del.collectionDelete.deletedCollectionId).toBe(c.id);
  });
});

describe("inventory arithmetic", () => {
  async function item(m: ReturnType<typeof makeMock>) {
    const d = await gql(m, `{ locations(first: 5) { nodes { id name } } productVariants(first: 1, query: "sku:CLASSI-M") { nodes { inventoryItem { id inventoryLevels(first: 5) { nodes { location { id name } quantities(names: ["available", "on_hand", "committed"]) { name quantity } } } } } } }`);
    const inv = d.productVariants.nodes[0].inventoryItem;
    const main = d.locations.nodes.find((l: any) => l.name === "Main Warehouse");
    const qty = (name: string) => inv.inventoryLevels.nodes.find((l: any) => l.location.id === main.id).quantities.find((q: any) => q.name === name).quantity;
    return { itemId: inv.id, locId: main.id, available: qty("available"), onHand: qty("on_hand") };
  }
  const levelQ = (itemId: string, locId: string) => `{ inventoryItem(id: "${itemId}") { inventoryLevel(locationId: "${locId}") { quantities(names: ["available", "on_hand", "committed", "damaged"]) { name quantity } } variant { inventoryQuantity product { totalInventory } } } }`;
  const read = async (m: ReturnType<typeof makeMock>, i: string, l: string) => { const d = (await gql(m, levelQ(i, l))).inventoryItem; return { q: Object.fromEntries(d.inventoryLevel.quantities.map((x: any) => [x.name, x.quantity])), v: d.variant }; };

  it("adjusts available (and on_hand) by delta and updates variant and product totals", async () => {
    const m = makeMock();
    const { itemId, locId } = await item(m);
    const before = await read(m, itemId, locId);
    const r = await gql(m, `mutation($i: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $i) { inventoryAdjustmentGroup { reason changes { name delta quantityAfterChange item { id } location { name } } } userErrors { field message code } } }`, {
      i: { name: "available", reason: "correction", changes: [{ inventoryItemId: itemId, locationId: locId, delta: -4 }] },
    });
    expect(r.inventoryAdjustQuantities.userErrors).toEqual([]);
    const changes = r.inventoryAdjustQuantities.inventoryAdjustmentGroup.changes;
    expect(changes.map((c: any) => [c.name, c.delta])).toEqual([["available", -4], ["on_hand", -4]]);
    expect(changes[0].quantityAfterChange).toBe(before.q.available - 4);
    const after = await read(m, itemId, locId);
    expect(after.q.available).toBe(before.q.available - 4);
    expect(after.q.on_hand).toBe(before.q.on_hand - 4);
    expect(after.v.inventoryQuantity).toBe(before.v.inventoryQuantity - 4);
    expect(after.v.product.totalInventory).toBe(before.v.product.totalInventory - 4);
  });

  it("sets quantities with compare-quantity protection", async () => {
    const m = makeMock();
    const { itemId, locId, available } = await item(m);
    const stale = await gql(m, `mutation($i: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $i) { inventoryAdjustmentGroup { id } userErrors { code message } } }`, {
      i: { name: "available", reason: "correction", quantities: [{ inventoryItemId: itemId, locationId: locId, quantity: 50, changeFromQuantity: available + 1 }] },
    });
    expect(stale.inventorySetQuantities.userErrors[0].code).toBe("CHANGE_FROM_QUANTITY_STALE");
    const ok = await gql(m, `mutation($i: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $i) { inventoryAdjustmentGroup { changes { name delta } } userErrors { message } } }`, {
      i: { name: "available", reason: "correction", quantities: [{ inventoryItemId: itemId, locationId: locId, quantity: 50, changeFromQuantity: available }] },
    });
    expect(ok.inventorySetQuantities.inventoryAdjustmentGroup.changes[0]).toEqual({ name: "available", delta: 50 - available });
    expect((await read(m, itemId, locId)).q.available).toBe(50);
    const neg = await gql(m, `mutation($i: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $i) { userErrors { code } } }`, { i: { name: "available", reason: "correction", quantities: [{ inventoryItemId: itemId, locationId: locId, quantity: -1 }] } });
    expect(neg.inventorySetQuantities.userErrors[0].code).toBe("INVALID_QUANTITY_NEGATIVE");
  });

  it("adjusting damaged changes on_hand but not available; unknown names and ids are userErrors", async () => {
    const m = makeMock();
    const { itemId, locId } = await item(m);
    const before = await read(m, itemId, locId);
    await gql(m, `mutation($i: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $i) { userErrors { message } } }`, { i: { name: "damaged", reason: "damaged", changes: [{ inventoryItemId: itemId, locationId: locId, delta: 2 }] } });
    const after = await read(m, itemId, locId);
    expect(after.q.damaged).toBe(2);
    expect(after.q.available).toBe(before.q.available);
    expect(after.q.on_hand).toBe(before.q.on_hand + 2);
    const bad = await gql(m, `mutation($i: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $i) { userErrors { field code } } }`, { i: { name: "committed", reason: "x", changes: [{ inventoryItemId: "gid://shopify/InventoryItem/1", locationId: locId, delta: 1 }] } });
    const codes = bad.inventoryAdjustQuantities.userErrors.map((e: any) => e.code);
    expect(codes).toContain("INVALID_QUANTITY_NAME");
    expect(codes).toContain("INVALID_INVENTORY_ITEM");
  });

  it("variant availability follows inventory", async () => {
    const m = makeMock();
    const d = await gql(m, `{ productVariants(first: 100, query: "inventory_quantity:0") { nodes { availableForSale inventoryQuantity } } }`);
    expect(d.productVariants.nodes.length).toBeGreaterThan(0);
    expect(d.productVariants.nodes.every((v: any) => v.availableForSale === false)).toBe(true);
  });
});

describe("tags and unknown nodes", () => {
  it("tagsAdd / tagsRemove work on products and customers", async () => {
    const m = makeMock();
    const p = (await gql(m, "{ products(first: 1) { nodes { id tags } } }")).products.nodes[0];
    const add = await gql(m, `mutation { tagsAdd(id: "${p.id}", tags: ["zeta", "alpha"]) { node { ... on Product { tags } } userErrors { message } } }`);
    expect(add.tagsAdd.node.tags).toEqual([...new Set([...p.tags, "alpha", "zeta"])].sort());
    const rm = await gql(m, `mutation { tagsRemove(id: "${p.id}", tags: ["zeta"]) { node { ... on Product { tags } } } }`);
    expect(rm.tagsRemove.node.tags).not.toContain("zeta");
    const bad = await gql(m, `mutation { tagsAdd(id: "gid://shopify/Product/404", tags: ["x"]) { userErrors { message } } }`);
    expect(bad.tagsAdd.userErrors).toHaveLength(1);
  });

  it("node(id) resolves any record by gid and nodes() preserves order with nulls", async () => {
    const m = makeMock();
    const p = (await gql(m, "{ products(first: 1) { nodes { id } } }")).products.nodes[0].id;
    const c = (await gql(m, "{ customers(first: 1) { nodes { id } } }")).customers.nodes[0].id;
    const d = await gql(m, `{ node(id: "${p}") { __typename id } nodes(ids: ["${c}", "gid://shopify/Product/404", "${p}"]) { __typename } }`);
    expect(d.node).toEqual({ __typename: "Product", id: p });
    expect(d.nodes).toEqual([{ __typename: "Customer" }, null, { __typename: "Product" }]);
  });

  it("untouched blank-validation: gqlBody returns no top-level errors for userErrors", async () => {
    const m = makeMock();
    const b = await gqlBody(m, `mutation { productCreate(product: { title: "" }) { userErrors { message } } }`);
    expect(b.errors).toBeUndefined();
    expect(b.data.productCreate.userErrors).toHaveLength(1);
  });
});
