// Products, variants, collections, inventory, locations, shop.
import { addVariant, createProduct, mediaImage, removeProduct, removeVariant, toMoneyStr, type VariantIn } from "../domain.js";
import { accessDenied, hooks, M, Q, R, type Ctx } from "../registry.js";
import { INVENTORY_NAMES } from "../store.js";
import { iso, num, scopeGranted, slugify, type Rec } from "../util.js";
import { blank, count, has, listRoot, normTags, numId, payload, setMetafield, ue } from "./util.js";

/* ------------------------------ queries ------------------------------ */

Q("shop", (_s, _a, ctx) => ctx.store.shop);
Q("currentAppInstallation", (_s, _a, ctx) => ({
  __typename: "AppInstallation", id: "gid://shopify/AppInstallation/1", launchUrl: `https://${ctx.core.shop}/admin/apps/mock`, uninstallUrl: null,
  accessScopes: [...ctx.scopes].sort().map((handle) => ({ __typename: "AccessScope", handle, description: handle.replace(/_/g, " ") })),
  app: { __typename: "App", id: "gid://shopify/App/1", title: "Vixi AI (mock)", handle: "hermes-mock", apiKey: "mock-api-key", developerName: "Vixi AI" },
  activeSubscriptions: [], allSubscriptions: [], oneTimePurchases: [],
}));

const productAcc = (ctx: Ctx) => ({
  title: (p: Rec) => p.title, status: (p: Rec) => p.status, vendor: (p: Rec) => p.vendor, product_type: (p: Rec) => p.productType, handle: (p: Rec) => p.handle,
  tag: (p: Rec) => p.tags, created_at: (p: Rec) => p.createdAt, updated_at: (p: Rec) => p.updatedAt, published_at: (p: Rec) => p.publishedAt,
  inventory_total: (p: Rec) => p.totalInventory, sku: (p: Rec) => ctx.store.variantsOf(p.id).map((v) => v.sku), barcode: (p: Rec) => ctx.store.variantsOf(p.id).map((v) => v.barcode),
  price: (p: Rec) => ctx.store.variantsOf(p.id).map((v) => v.price), collection_id: (p: Rec) => ctx.store.collectionsOf(p.id).map((c) => c.id.split("/").pop()),
  gift_card: (p: Rec) => String(!!p.isGiftCard), out_of_stock_somewhere: (p: Rec) => String(p.hasOutOfStockVariants), tag_not: (p: Rec) => p.tags.length ? "" : "",
  has_only_default_variant: (p: Rec) => String(p.hasOnlyDefaultVariant),
});
Q("products", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("products"), productAcc(ctx), (p) => [p.title, p.vendor, p.productType, p.handle, ...p.tags],
  { CREATED_AT: (p) => p.createdAt, UPDATED_AT: (p) => p.updatedAt, TITLE: (p) => p.title.toLowerCase(), VENDOR: (p) => p.vendor.toLowerCase(), PRODUCT_TYPE: (p) => p.productType.toLowerCase(), INVENTORY_TOTAL: (p) => p.totalInventory, PUBLISHED_AT: (p) => p.publishedAt ?? "", RELEVANCE: (p) => Number(numId(p.id)) }), ["read_products"]);
Q("product", (_s, a, ctx) => ctx.store.get("products", a.id) ?? null, ["read_products"]);
Q("productByHandle", (_s, a, ctx) => ctx.store.list("products").find((p) => p.handle === a.handle) ?? null, ["read_products"]);
Q("productByIdentifier", (_s, a, ctx) => a.identifier.id ? ctx.store.get("products", a.identifier.id) ?? null : ctx.store.list("products").find((p) => p.handle === a.identifier.handle) ?? null, ["read_products"]);
Q("productsCount", (_s, a, ctx, info) => count(listRoot(ctx, info, a, ctx.store.list("products"), productAcc(ctx), (p) => [p.title], {}).length, a), ["read_products"]);
Q("productTags", (_s, _a, ctx) => [...new Set(ctx.store.list("products").flatMap((p) => p.tags))].sort().map((t) => t), ["read_products"]);
Q("productTypes", (_s, _a, ctx) => [...new Set(ctx.store.list("products").map((p) => p.productType).filter(Boolean))].sort(), ["read_products"]);
Q("productVendors", (_s, _a, ctx) => [...new Set(ctx.store.list("products").map((p) => p.vendor).filter(Boolean))].sort(), ["read_products"]);

const variantAcc = (ctx: Ctx) => ({
  sku: (v: Rec) => v.sku, barcode: (v: Rec) => v.barcode, title: (v: Rec) => v.title, price: (v: Rec) => v.price, product_id: (v: Rec) => v.productId.split("/").pop(),
  inventory_quantity: (v: Rec) => v.inventoryQuantity, product_title: (v: Rec) => ctx.store.get("products", v.productId)?.title, vendor: (v: Rec) => ctx.store.get("products", v.productId)?.vendor,
  product_status: (v: Rec) => ctx.store.get("products", v.productId)?.status, created_at: (v: Rec) => v.createdAt, updated_at: (v: Rec) => v.updatedAt,
  inventory_policy: (v: Rec) => v.inventoryPolicy, option1: (v: Rec) => v.selectedOptions[0]?.value, option2: (v: Rec) => v.selectedOptions[1]?.value,
});
Q("productVariants", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("variants"), variantAcc(ctx), (v) => [v.title, v.sku ?? "", v.displayName],
  { SKU: (v) => v.sku ?? "", TITLE: (v) => v.title, FULL_TITLE: (v) => v.displayName, NAME: (v) => v.displayName, INVENTORY_QUANTITY: (v) => v.inventoryQuantity, POSITION: (v) => v.position }), ["read_products"]);
Q("productVariant", (_s, a, ctx) => ctx.store.get("variants", a.id) ?? null, ["read_products"]);
Q("productVariantsCount", (_s, a, ctx, info) => count(listRoot(ctx, info, a, ctx.store.list("variants"), variantAcc(ctx), (v) => [v.title], {}).length, a), ["read_products"]);

const collectionAcc = {
  title: (c: Rec) => c.title, handle: (c: Rec) => c.handle, updated_at: (c: Rec) => c.updatedAt, collection_type: (c: Rec) => (c.ruleSet ? "smart" : "custom"),
  product_id: (c: Rec) => c.productIds.map((x: string) => x.split("/").pop()),
};
Q("collections", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("collections"), collectionAcc, (c) => [c.title, c.handle], { TITLE: (c) => c.title.toLowerCase(), UPDATED_AT: (c) => c.updatedAt }), ["read_products"]);
Q("collection", (_s, a, ctx) => ctx.store.get("collections", a.id) ?? null, ["read_products"]);
Q("collectionByHandle", (_s, a, ctx) => ctx.store.list("collections").find((c) => c.handle === a.handle) ?? null, ["read_products"]);
Q("collectionByIdentifier", (_s, a, ctx) => a.identifier.id ? ctx.store.get("collections", a.identifier.id) ?? null : ctx.store.list("collections").find((c) => c.handle === a.identifier.handle) ?? null, ["read_products"]);
Q("collectionsCount", (_s, a, ctx, info) => count(listRoot(ctx, info, a, ctx.store.list("collections"), collectionAcc, (c) => [c.title], {}).length, a), ["read_products"]);

const itemAcc = (ctx: Ctx) => ({ sku: (i: Rec) => i.sku, tracked: (i: Rec) => String(i.tracked), created_at: (i: Rec) => i.createdAt, updated_at: (i: Rec) => i.updatedAt, id: (i: Rec) => numId(i.id), variant_id: (i: Rec) => i.variantId.split("/").pop(), _: () => ctx });
Q("inventoryItems", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("inventoryItems"), itemAcc(ctx), (i) => [i.sku ?? ""], {}), ["read_inventory"]);
Q("inventoryItem", (_s, a, ctx) => ctx.store.get("inventoryItems", a.id) ?? null, ["read_inventory"]);
Q("inventoryLevel", (_s, a, ctx) => ctx.store.get("inventoryLevels", a.id) ?? null, ["read_inventory"]);
Q("locations", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("locations").filter((l) => a.includeInactive || l.isActive), { name: (l: Rec) => l.name, active: (l: Rec) => String(l.isActive), location_id: (l: Rec) => numId(l.id) }, (l) => [l.name], { NAME: (l) => l.name.toLowerCase() }, "NAME"), ["read_locations", "read_inventory"]);
Q("location", (_s, a, ctx) => (a.id ? ctx.store.get("locations", a.id) : ctx.store.primaryLocation()) ?? null, ["read_locations", "read_inventory"]);
Q("locationsCount", (_s, a, ctx) => count(ctx.store.list("locations").length, a), ["read_locations", "read_inventory"]);

/* Node / nodes: scope is that of the underlying type. */
const NODE_SCOPE: Record<string, string> = {
  Product: "read_products", ProductVariant: "read_products", Collection: "read_products", Order: "read_orders", Customer: "read_customers", DraftOrder: "read_draft_orders",
  InventoryItem: "read_inventory", InventoryLevel: "read_inventory", Location: "read_locations", Page: "read_online_store_pages", Blog: "read_content", Article: "read_content",
  Menu: "read_online_store_navigation", UrlRedirect: "read_online_store_navigation", OnlineStoreTheme: "read_themes", Market: "read_markets", GiftCard: "read_gift_cards",
  DiscountCodeNode: "read_discounts", DiscountAutomaticNode: "read_discounts", FulfillmentOrder: "read_merchant_managed_fulfillment_orders",
};
function resolveNode(ctx: Ctx, id: string): Rec | null {
  const type = ctx.store.typeOf(id);
  if (!type) return null;
  const need = NODE_SCOPE[type];
  if (need && !scopeGranted(ctx.scopes, need)) throw accessDenied(type, [need]);
  if (type === "Fulfillment") { for (const o of ctx.store.list("orders")) { const f = o.fulfillments.find((x: Rec) => x.id === id); if (f) return f; } return null; }
  if (type === "BulkOperation") return ctx.store.get("bulkOperations", id) ? hooks.bulkAdvance?.(ctx, id) ?? ctx.store.get("bulkOperations", id)! : null;
  if (type === "LineItem") return ctx.store.findLineItem(id)?.item ?? null;
  return ctx.store.byGid(id) ?? null;
}
Q("node", (_s, a, ctx) => resolveNode(ctx, a.id));
Q("nodes", (_s, a, ctx) => (a.ids as string[]).map((id) => resolveNode(ctx, id)));

/* ------------------------------ type fields ------------------------------ */

R("Product.variants", (p, a, ctx) => ctx.store.variantsOf(p.id).sort((x, y) => (a.sortKey === "SKU" ? (x.sku ?? "").localeCompare(y.sku ?? "") : x.position - y.position)));
R("Product.collections", (p, _a, ctx) => ctx.store.collectionsOf(p.id));
R("Product.images", (p) => (p.media as Rec[]).map((m) => m.image).filter(Boolean));
R("Product.inCollection", (p, a, ctx) => { const c = ctx.store.get("collections", a.id); return !!c && ctx.store.collectionHas(c, p); });
R("Product.options", (p, a) => (a.first != null ? p.options.slice(0, a.first) : p.options));
R("Product.hasOutOfStockVariants", (p) => p.hasOutOfStockVariants);
R("ProductVariant.product", (v, _a, ctx) => ctx.store.get("products", v.productId));
R("ProductVariant.inventoryItem", (v, _a, ctx) => ctx.store.get("inventoryItems", v.inventoryItemId));
R("ProductVariant.image", () => null);
R("InventoryItem.variant", (i, _a, ctx) => ctx.store.get("variants", i.variantId));
R("InventoryItem.variants", (i, _a, ctx) => [ctx.store.get("variants", i.variantId)].filter(Boolean));
R("InventoryItem.inventoryLevels", (i, a, ctx) => ctx.store.levelsOfItem(i.id).filter((l) => a.includeInactive || l.isActive));
R("InventoryItem.inventoryLevel", (i, a, ctx) => ctx.store.levelOf(i.id, a.locationId) ?? null);
R("InventoryItem.locationsCount", (i, _a, ctx) => count(ctx.store.levelsOfItem(i.id).length, {}));
R("InventoryItem.measurement", (i) => ({ __typename: "InventoryItemMeasurement", id: `${i.id}/m`, weight: { __typename: "Weight", unit: "KILOGRAMS", value: 0 } }));
R("InventoryLevel.item", (l, _a, ctx) => ctx.store.get("inventoryItems", l.itemId));
R("InventoryLevel.location", (l, _a, ctx) => ctx.store.get("locations", l.locationId));
R("InventoryLevel.quantities", (l, a) => (a.names as string[]).map((name) => ({ __typename: "InventoryQuantity", id: `${l.id}&name=${name}`, name, quantity: l.quantities[name] ?? 0, updatedAt: l.updatedAt })));
R("Location.inventoryLevels", (l, a, ctx) => ctx.store.levelsOfLocation(l.id));
R("Location.inventoryLevel", (l, a, ctx) => ctx.store.levelOf(a.inventoryItemId, l.id) ?? null);
R("Collection.products", (c, a, ctx) => ctx.store.productsOfCollection(c));
R("Collection.productsCount", (c, _a, ctx) => count(ctx.store.productsOfCollection(c).length, {}));
R("Collection.hasProduct", (c, a, ctx) => { const p = ctx.store.get("products", a.id); return !!p && ctx.store.collectionHas(c, p); });
R("InventoryChange.item", (c, _a, ctx) => ctx.store.get("inventoryItems", c.itemId));
R("InventoryChange.location", (c, _a, ctx) => ctx.store.get("locations", c.locationId));

/* ------------------------------ product mutations ------------------------------ */

const PROD_SCOPE = ["write_products"];

function applyProductFields(ctx: Ctx, p: Rec, inp: Rec): void {
  const st = ctx.store;
  if (has(inp, "title")) p.title = inp.title;
  if (has(inp, "vendor")) p.vendor = inp.vendor ?? "";
  if (has(inp, "productType")) p.productType = inp.productType ?? "";
  if (has(inp, "tags")) p.tags = normTags(inp.tags);
  if (has(inp, "descriptionHtml")) p.descriptionHtml = inp.descriptionHtml ?? "";
  if (has(inp, "templateSuffix")) p.templateSuffix = inp.templateSuffix;
  if (has(inp, "seo") && inp.seo) p.seo = { __typename: "SEO", title: inp.seo.title ?? p.seo?.title ?? null, description: inp.seo.description ?? p.seo?.description ?? null };
  if (has(inp, "status")) { p.status = inp.status; if (inp.status === "ACTIVE" && !p.publishedAt) p.publishedAt = st.stamp(); if (inp.status !== "ACTIVE") p.publishedAt = null; }
  if (has(inp, "giftCard")) p.isGiftCard = !!inp.giftCard;
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(st, p.id, m.namespace ?? "custom", m.key, m.value, m.type);
}
function validateProductInput(inp: Rec, creating: boolean): Rec[] {
  const errs: Rec[] = [];
  if ((creating || has(inp, "title")) && blank(inp.title)) errs.push(ue(["title"], "Title can't be blank", "BLANK"));
  else if (inp.title && String(inp.title).length > 255) errs.push(ue(["title"], "Title is too long (maximum is 255 characters)", "TOO_LONG"));
  if (inp.handle && String(inp.handle).length > 255) errs.push(ue(["handle"], "Handle is too long (maximum is 255 characters)", "TOO_LONG"));
  for (const t of inp.tags ?? []) if (String(t).length > 255) errs.push(ue(["tags"], "Tags is too long (maximum is 255 characters)", "TOO_LONG"));
  return errs;
}

M("productCreate", (_s, a, ctx) => {
  const inp = a.product ?? a.input ?? {};
  const errs = validateProductInput(inp, true);
  if (errs.length) return payload({ product: null, shop: ctx.store.shop }, errs);
  const p = createProduct(ctx.store, { title: inp.title, handle: inp.handle, status: inp.status, vendor: inp.vendor, productType: inp.productType, tags: inp.tags, descriptionHtml: inp.descriptionHtml, seo: inp.seo, templateSuffix: inp.templateSuffix, productOptions: inp.productOptions, giftCard: inp.giftCard });
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(ctx.store, p.id, m.namespace ?? "custom", m.key, m.value, m.type);
  for (const cid of inp.collectionsToJoin ?? []) { const c = ctx.store.get("collections", cid); if (c && !c.ruleSet && !c.productIds.includes(p.id)) c.productIds.push(p.id); }
  for (const m of a.media ?? []) if (m.originalSource) p.media.push(mediaImage(ctx.store, m.originalSource, m.alt ?? p.title));
  ctx.store.recomputeProduct(p);
  return payload({ product: p, shop: ctx.store.shop });
}, PROD_SCOPE);

M("productUpdate", (_s, a, ctx) => {
  const inp = a.product ?? a.input ?? {};
  const id = inp.id ?? a.identifier?.id;
  const p = ctx.store.get("products", id) ?? (a.identifier?.handle ? ctx.store.list("products").find((x) => x.handle === a.identifier.handle) : undefined);
  if (!p) return payload({ product: null }, [ue(["id"], "Product does not exist", "PRODUCT_DOES_NOT_EXIST")]);
  const errs = validateProductInput(inp, false);
  if (errs.length) return payload({ product: null }, errs);
  const oldHandle = p.handle;
  applyProductFields(ctx, p, inp);
  if (has(inp, "handle") && inp.handle) {
    p.handle = ctx.store.uniqueHandle("products", slugify(inp.handle), p.id);
    if (inp.redirectNewHandle && p.handle !== oldHandle) ctx.store.put("redirects", { __typename: "UrlRedirect", id: ctx.store.newId("UrlRedirect"), path: `/products/${oldHandle}`, target: `/products/${p.handle}` });
  }
  for (const cid of inp.collectionsToJoin ?? []) { const c = ctx.store.get("collections", cid); if (c && !c.ruleSet && !c.productIds.includes(p.id)) c.productIds.push(p.id); }
  for (const cid of inp.collectionsToLeave ?? []) { const c = ctx.store.get("collections", cid); if (c && !c.ruleSet) c.productIds = c.productIds.filter((x: string) => x !== p.id); }
  for (const m of a.media ?? []) if (m.originalSource) p.media.push(mediaImage(ctx.store, m.originalSource, m.alt ?? p.title));
  ctx.store.recomputeProduct(p);
  return payload({ product: p });
}, PROD_SCOPE);

M("productDelete", (_s, a, ctx) => {
  const id = a.input?.id;
  if (!ctx.store.get("products", id)) return payload({ deletedProductId: null, shop: ctx.store.shop }, [ue(["id"], "Product does not exist", "PRODUCT_DOES_NOT_EXIST")]);
  removeProduct(ctx.store, id);
  return payload({ deletedProductId: id, shop: ctx.store.shop, productDeleteOperation: null });
}, PROD_SCOPE);

M("productChangeStatus", (_s, a, ctx) => {
  const p = ctx.store.get("products", a.productId);
  if (!p) return payload({ product: null }, [ue(["productId"], "Product does not exist", "PRODUCT_NOT_FOUND")]);
  applyProductFields(ctx, p, { status: a.status });
  ctx.store.recomputeProduct(p);
  return payload({ product: p });
}, PROD_SCOPE);

function variantInFrom(v: Rec): VariantIn {
  return {
    price: v.price, compareAtPrice: v.compareAtPrice, sku: v.inventoryItem?.sku, barcode: v.barcode, optionValues: (v.optionValues ?? []).map((o: Rec) => ({ optionName: o.optionName, name: o.name })),
    inventoryPolicy: v.inventoryPolicy, taxable: v.taxable, tracked: v.inventoryItem?.tracked, cost: v.inventoryItem?.cost, requiresShipping: v.inventoryItem?.requiresShipping,
    quantities: (v.inventoryQuantities ?? []).map((q: Rec) => ({ locationId: q.locationId, quantity: q.availableQuantity ?? q.quantity })),
  };
}
function checkPrice(v: Rec, i: number): Rec[] {
  const errs: Rec[] = [];
  for (const k of ["price", "compareAtPrice"]) {
    if (v[k] != null && (Number.isNaN(Number(v[k])) || Number(v[k]) < 0)) errs.push(ue(["variants", i, k], `${k === "price" ? "Price" : "Compare at price"} must be greater than or equal to 0`, "GREATER_THAN_OR_EQUAL_TO"));
    else if (v[k] != null && Number(v[k]) >= 1e9) errs.push(ue(["variants", i, k], `${k === "price" ? "Price" : "Compare at price"} must be less than 1000000000`, "INVALID_INPUT"));
  }
  return errs;
}
const comboKey = (ovs: Array<{ optionName?: string | null; name?: string | null }>) => ovs.map((o) => `${o.optionName}=${o.name}`).sort().join("|");

M("productVariantsBulkCreate", (_s, a, ctx) => {
  const st = ctx.store;
  const p = st.get("products", a.productId);
  if (!p) return payload({ product: null, productVariants: null }, [ue(["productId"], "Product does not exist", "PRODUCT_DOES_NOT_EXIST")]);
  const errs: Rec[] = [];
  const existing = st.variantsOf(p.id);
  const realOptions = (p.options as Rec[]).filter((o) => !(o.name === "Title" && o.values.length <= 1 && o.values[0] === "Default Title"));
  const seen = new Set(existing.map((v) => comboKey(v.selectedOptions.map((s: Rec) => ({ optionName: s.name, name: s.value })))));
  (a.variants as Rec[]).forEach((v, i) => {
    errs.push(...checkPrice(v, i));
    const ovs: Rec[] = v.optionValues ?? [];
    for (const ov of ovs) if (realOptions.length && !realOptions.some((o) => o.name === ov.optionName)) errs.push(ue(["variants", i, "optionValues"], `Option ${ov.optionName} does not exist`, "INVALID"));
    for (const o of realOptions) if (!ovs.some((ov) => ov.optionName === o.name)) errs.push(ue(["variants", i], `You need to add option values for ${o.name}`, "NEED_TO_ADD_OPTION_VALUES"));
    const key = comboKey(ovs.length ? ovs : [{ optionName: "Title", name: "Default Title" }]);
    if (seen.has(key)) errs.push(ue(["variants", i], `The variant '${ovs.map((o) => o.name).join(" / ") || "Default Title"}' already exists. Please change at least one option value.`, "VARIANT_ALREADY_EXISTS"));
    seen.add(key);
  });
  if (errs.length) return payload({ product: p, productVariants: [] }, errs);
  const created = (a.variants as Rec[]).map((v) => addVariant(st, p, variantInFrom(v)));
  const onlyDefault = existing.length === 1 && existing[0]!.title === "Default Title";
  if (onlyDefault && a.strategy !== "PRESERVE_STANDALONE_VARIANT" && (a.variants as Rec[]).some((v) => v.optionValues?.length)) removeVariant(st, existing[0]!.id);
  st.recomputeProduct(p);
  return payload({ product: p, productVariants: created });
}, PROD_SCOPE);

M("productVariantsBulkUpdate", (_s, a, ctx) => {
  const st = ctx.store;
  const p = st.get("products", a.productId);
  if (!p) return payload({ product: null, productVariants: null }, [ue(["productId"], "Product does not exist", "PRODUCT_DOES_NOT_EXIST")]);
  const errs: Rec[] = [];
  const targets: Array<[Rec, Rec]> = [];
  (a.variants as Rec[]).forEach((inp, i) => {
    const v = inp.id ? st.get("variants", inp.id) : undefined;
    if (!v || v.productId !== p.id) { errs.push(ue(["variants", i, "id"], "Product variant does not exist", "PRODUCT_VARIANT_DOES_NOT_EXIST")); return; }
    errs.push(...checkPrice(inp, i));
    targets.push([v, inp]);
  });
  if (errs.length && !a.allowPartialUpdates) return payload({ product: p, productVariants: null }, errs);
  const updated = targets.map(([v, inp]) => {
    if (has(inp, "price") && inp.price != null) v.price = toMoneyStr(inp.price);
    if (has(inp, "compareAtPrice")) v.compareAtPrice = inp.compareAtPrice == null ? null : toMoneyStr(inp.compareAtPrice);
    if (has(inp, "barcode")) v.barcode = inp.barcode;
    if (has(inp, "inventoryPolicy")) v.inventoryPolicy = inp.inventoryPolicy;
    if (has(inp, "taxable")) v.taxable = inp.taxable;
    const item = st.get("inventoryItems", v.inventoryItemId);
    if (item && inp.inventoryItem) {
      if (has(inp.inventoryItem, "sku")) { v.sku = inp.inventoryItem.sku; item.sku = inp.inventoryItem.sku; }
      if (has(inp.inventoryItem, "tracked")) item.tracked = !!inp.inventoryItem.tracked;
      if (has(inp.inventoryItem, "cost") && inp.inventoryItem.cost != null) item.unitCost = { __typename: "MoneyV2", amount: toMoneyStr(inp.inventoryItem.cost), currencyCode: st.currency };
      if (has(inp.inventoryItem, "requiresShipping")) item.requiresShipping = !!inp.inventoryItem.requiresShipping;
      item.updatedAt = st.stamp();
    }
    for (const q of inp.inventoryQuantities ?? []) { const l = st.levelOf(v.inventoryItemId, q.locationId); if (l) { l.quantities.available = q.availableQuantity; st.fixLevel(l); } }
    v.updatedAt = st.stamp();
    return v;
  });
  st.recomputeProduct(p);
  return payload({ product: p, productVariants: updated }, errs);
}, PROD_SCOPE);

M("productVariantsBulkDelete", (_s, a, ctx) => {
  const st = ctx.store;
  const p = st.get("products", a.productId);
  if (!p) return payload({ product: null }, [ue(["productId"], "Product does not exist", "PRODUCT_DOES_NOT_EXIST")]);
  const errs: Rec[] = [];
  (a.variantsIds as string[]).forEach((id, i) => { const v = st.get("variants", id); if (!v || v.productId !== p.id) errs.push(ue(["variantsIds", i], "At least one variant does not belong to the product", "AT_LEAST_ONE_VARIANT_DOES_NOT_BELONG_TO_THE_PRODUCT")); });
  if (!errs.length && new Set(a.variantsIds).size >= st.variantsOf(p.id).length) errs.push(ue(["variantsIds"], "Cannot delete all variants of a product", "CANNOT_DELETE_LAST_VARIANT"));
  if (errs.length) return payload({ product: p }, errs);
  for (const id of new Set(a.variantsIds as string[])) removeVariant(st, id);
  st.recomputeProduct(p);
  return payload({ product: p });
}, PROD_SCOPE);

M("productSet", (_s, a, ctx) => {
  const st = ctx.store;
  const inp = a.input as Rec;
  const idArg = a.identifier?.id ?? inp.id;
  let p = idArg ? st.get("products", idArg) : a.identifier?.handle ? st.list("products").find((x) => x.handle === a.identifier.handle) : undefined;
  if (idArg && !p) return payload({ product: null, productSetOperation: null }, [ue(["input", "id"], "Product does not exist", "PRODUCT_DOES_NOT_EXIST")]);
  const errs = validateProductInput(inp, !p);
  (inp.variants ?? []).forEach((v: Rec, i: number) => errs.push(...checkPrice(v, i).map((e) => ({ ...e, field: ["input", ...e.field] }))));
  if (errs.length) return payload({ product: null, productSetOperation: null }, errs.map((e) => ({ ...e, field: e.field[0] === "input" ? e.field : ["input", ...e.field] })));
  if (!p) p = createProduct(st, { title: inp.title, handle: inp.handle, status: inp.status, vendor: inp.vendor, productType: inp.productType, tags: inp.tags, descriptionHtml: inp.descriptionHtml, seo: inp.seo, productOptions: (inp.productOptions ?? []).map((o: Rec) => ({ name: o.name, values: o.values })) }, !inp.variants?.length);
  else applyProductFields(ctx, p, inp);
  if (p && has(inp, "handle") && inp.handle) p.handle = st.uniqueHandle("products", slugify(inp.handle), p.id);
  if (inp.productOptions?.length && p) {
    p.options = inp.productOptions.map((o: Rec, i: number) => ({ __typename: "ProductOption", id: st.newId("ProductOption"), name: o.name, position: i + 1, values: [], optionValues: [], declared: (o.values ?? []).map((x: Rec) => x.name), linkedMetafield: null }));
  }
  if (inp.variants?.length && p) {
    const existing = st.variantsOf(p.id);
    const keep = new Set<string>();
    for (const vin of inp.variants as Rec[]) {
      const ovs = (vin.optionValues ?? []).map((o: Rec) => ({ optionName: o.optionName, name: o.name }));
      const key = comboKey(ovs);
      let v = vin.id ? st.get("variants", vin.id) : existing.find((x) => comboKey(x.selectedOptions.map((s: Rec) => ({ optionName: s.name, name: s.value }))) === key);
      if (v) {
        if (vin.price != null) v.price = toMoneyStr(vin.price);
        if (has(vin, "compareAtPrice")) v.compareAtPrice = vin.compareAtPrice == null ? null : toMoneyStr(vin.compareAtPrice);
        if (has(vin, "sku")) { v.sku = vin.sku; }
        if (has(vin, "barcode")) v.barcode = vin.barcode;
        if (vin.inventoryItem && has(vin.inventoryItem, "tracked")) { const it = st.get("inventoryItems", v.inventoryItemId); if (it) it.tracked = !!vin.inventoryItem.tracked; }
        for (const q of vin.inventoryQuantities ?? []) { const l = st.ensureLevel(v.inventoryItemId, q.locationId); l.quantities.available = q.quantity; st.fixLevel(l); }
      } else {
        v = addVariant(st, p, { price: vin.price, compareAtPrice: vin.compareAtPrice, sku: vin.sku ?? vin.inventoryItem?.sku, barcode: vin.barcode, optionValues: ovs, tracked: vin.inventoryItem?.tracked, cost: vin.inventoryItem?.cost, inventoryPolicy: vin.inventoryPolicy, quantities: (vin.inventoryQuantities ?? []).map((q: Rec) => ({ locationId: q.locationId, quantity: q.quantity })) });
      }
      keep.add(v.id);
    }
    for (const v of st.variantsOf(p.id)) if (!keep.has(v.id)) removeVariant(st, v.id);
    st.variantsOf(p.id).forEach((x, i) => { x.position = i + 1; });
  }
  if (inp.collections && p) for (const c of st.list("collections")) if (!c.ruleSet) { const inc = inp.collections.includes(c.id); c.productIds = c.productIds.filter((x: string) => x !== p!.id); if (inc) c.productIds.push(p.id); }
  if (p) st.recomputeProduct(p);
  return payload({ product: p, productSetOperation: null });
}, PROD_SCOPE);

/* ------------------------------ collections ------------------------------ */

function ruleSetFrom(rs: Rec | null | undefined): Rec | null {
  if (!rs) return null;
  return { __typename: "CollectionRuleSet", appliedDisjunctively: !!rs.appliedDisjunctively, rules: (rs.rules ?? []).map((r: Rec) => ({ __typename: "CollectionRule", column: r.column, relation: r.relation, condition: r.condition, conditionObject: null })) };
}
M("collectionCreate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.input as Rec;
  if (blank(inp.title)) return payload({ collection: null }, [ue(["title"], "Title can't be blank", "BLANK")]);
  const at = st.stamp();
  const bad = (inp.products ?? []).filter((id: string) => !st.get("products", id));
  if (bad.length) return payload({ collection: null }, [ue(["products"], "Product does not exist", "INVALID")]);
  const c = st.put("collections", {
    __typename: "Collection", id: st.newId("Collection"), title: inp.title, handle: st.uniqueHandle("collections", inp.handle ? slugify(inp.handle) : slugify(inp.title)), descriptionHtml: inp.descriptionHtml ?? "",
    description: String(inp.descriptionHtml ?? "").replace(/<[^>]*>/g, " ").trim(), sortOrder: inp.sortOrder ?? "BEST_SELLING", productIds: [...(inp.ruleSet ? [] : inp.products ?? [])], ruleSet: ruleSetFrom(inp.ruleSet),
    seo: { __typename: "SEO", title: inp.seo?.title ?? null, description: inp.seo?.description ?? null }, templateSuffix: inp.templateSuffix ?? null, image: inp.image ? { __typename: "Image", url: inp.image.src ?? "", altText: inp.image.altText ?? null } : null, updatedAt: at, createdAt: at,
  });
  return payload({ collection: c });
}, PROD_SCOPE);
M("collectionUpdate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.input as Rec;
  const c = st.get("collections", inp.id);
  if (!c) return payload({ collection: null, job: null }, [ue(["id"], "Collection does not exist", "COLLECTION_DOES_NOT_EXIST")]);
  if (has(inp, "title") && blank(inp.title)) return payload({ collection: null, job: null }, [ue(["title"], "Title can't be blank", "BLANK")]);
  if (has(inp, "title")) c.title = inp.title;
  if (has(inp, "descriptionHtml")) { c.descriptionHtml = inp.descriptionHtml ?? ""; c.description = String(c.descriptionHtml).replace(/<[^>]*>/g, " ").trim(); }
  if (inp.handle) c.handle = st.uniqueHandle("collections", slugify(inp.handle), c.id);
  if (has(inp, "sortOrder") && inp.sortOrder) c.sortOrder = inp.sortOrder;
  if (inp.ruleSet) c.ruleSet = ruleSetFrom(inp.ruleSet);
  if (inp.seo) c.seo = { __typename: "SEO", title: inp.seo.title ?? c.seo.title, description: inp.seo.description ?? c.seo.description };
  if (inp.products && !c.ruleSet) c.productIds = [...inp.products];
  c.updatedAt = st.stamp();
  return payload({ collection: c, job: null });
}, PROD_SCOPE);
M("collectionDelete", (_s, a, ctx) => {
  const id = a.input?.id;
  if (!ctx.store.get("collections", id)) return payload({ deletedCollectionId: null, shop: ctx.store.shop }, [ue(["id"], "Collection does not exist", "COLLECTION_DOES_NOT_EXIST")]);
  ctx.store.remove("collections", id);
  return payload({ deletedCollectionId: id, shop: ctx.store.shop });
}, PROD_SCOPE);
M("collectionAddProducts", (_s, a, ctx) => {
  const st = ctx.store;
  const c = st.get("collections", a.id);
  if (!c) return payload({ collection: null }, [ue(["id"], "Collection does not exist", "COLLECTION_DOES_NOT_EXIST")]);
  if (c.ruleSet) return payload({ collection: null }, [ue(["id"], "Can't manually add products to a smart collection", "CANT_ADD_TO_SMART_COLLECTION")]);
  const bad = (a.productIds as string[]).findIndex((id) => !st.get("products", id));
  if (bad >= 0) return payload({ collection: null }, [ue(["productIds"], "Product does not exist", "INVALID")]);
  for (const id of a.productIds) if (!c.productIds.includes(id)) c.productIds.push(id);
  c.updatedAt = st.stamp();
  return payload({ collection: c });
}, PROD_SCOPE);
M("collectionRemoveProducts", (_s, a, ctx) => {
  const c = ctx.store.get("collections", a.id);
  if (!c) return payload({ job: null }, [ue(["id"], "Collection does not exist", "COLLECTION_DOES_NOT_EXIST")]);
  if (c.ruleSet) return payload({ job: null }, [ue(["id"], "Can't manually remove products from a smart collection", "CANT_REMOVE_FROM_SMART_COLLECTION")]);
  c.productIds = c.productIds.filter((x: string) => !a.productIds.includes(x));
  c.updatedAt = ctx.store.stamp();
  return payload({ job: { __typename: "Job", id: ctx.store.newId("Job"), done: true } });
}, PROD_SCOPE);

/* ------------------------------ inventory ------------------------------ */

const ADJUSTABLE = INVENTORY_NAMES.filter((n) => n !== "committed");
function groupOf(ctx: Ctx, reason: string, ref: string | null, changes: Rec[]): Rec {
  return { __typename: "InventoryAdjustmentGroup", id: ctx.store.newId("InventoryAdjustmentGroup"), createdAt: ctx.store.stamp(), reason, referenceDocumentUri: ref, changes, app: null, staffMember: null };
}
M("inventoryAdjustQuantities", (_s, a, ctx) => {
  const st = ctx.store, inp = a.input as Rec;
  const errs: Rec[] = [];
  if (!(ADJUSTABLE as readonly string[]).includes(inp.name)) errs.push(ue(["input", "name"], `The specified quantity name is invalid. Valid values are: ${ADJUSTABLE.join(", ")}.`, "INVALID_QUANTITY_NAME"));
  (inp.changes as Rec[]).forEach((c, i) => {
    if (!st.get("inventoryItems", c.inventoryItemId)) errs.push(ue(["input", "changes", i, "inventoryItemId"], "The specified inventory item could not be found.", "INVALID_INVENTORY_ITEM"));
    if (!st.get("locations", c.locationId)) errs.push(ue(["input", "changes", i, "locationId"], "The specified location could not be found.", "INVALID_LOCATION"));
    const l = st.levelOf(c.inventoryItemId, c.locationId);
    if (l && c.changeFromQuantity != null && c.changeFromQuantity !== l.quantities[inp.name]) errs.push(ue(["input", "changes", i, "changeFromQuantity"], `The specified compare quantity ${c.changeFromQuantity} does not match the current quantity ${l.quantities[inp.name]}.`, "CHANGE_FROM_QUANTITY_STALE"));
  });
  if (errs.length) return payload({ inventoryAdjustmentGroup: null }, errs);
  const out: Rec[] = [];
  const touched = new Set<string>();
  for (const c of inp.changes as Rec[]) {
    const l = st.ensureLevel(c.inventoryItemId, c.locationId);
    const key = inp.name === "on_hand" ? "available" : inp.name;
    l.quantities[key] += c.delta;
    st.fixLevel(l);
    out.push({ __typename: "InventoryChange", name: inp.name, delta: c.delta, itemId: c.inventoryItemId, locationId: c.locationId, quantityAfterChange: l.quantities[inp.name], ledgerDocumentUri: c.ledgerDocumentUri ?? null });
    if (inp.name === "available") out.push({ __typename: "InventoryChange", name: "on_hand", delta: c.delta, itemId: c.inventoryItemId, locationId: c.locationId, quantityAfterChange: l.quantities.on_hand, ledgerDocumentUri: null });
    touched.add(st.get("inventoryItems", c.inventoryItemId)!.variantId);
  }
  for (const vid of touched) { const v = st.get("variants", vid); if (v) st.recomputeProduct(st.get("products", v.productId)!); }
  return payload({ inventoryAdjustmentGroup: groupOf(ctx, inp.reason, inp.referenceDocumentUri ?? null, out) });
}, ["write_inventory"]);

M("inventorySetQuantities", (_s, a, ctx) => {
  const st = ctx.store, inp = a.input as Rec;
  const errs: Rec[] = [];
  if (inp.name !== "available" && inp.name !== "on_hand") errs.push(ue(["input", "name"], "The specified quantity name is invalid. Valid values are: available, on_hand.", "INVALID_NAME"));
  (inp.quantities as Rec[]).forEach((q, i) => {
    if (q.quantity < 0) errs.push(ue(["input", "quantities", i, "quantity"], "The quantity can't be negative.", "INVALID_QUANTITY_NEGATIVE"));
    if (!st.get("inventoryItems", q.inventoryItemId)) errs.push(ue(["input", "quantities", i, "inventoryItemId"], "The specified inventory item could not be found.", "INVALID_INVENTORY_ITEM"));
    if (!st.get("locations", q.locationId)) errs.push(ue(["input", "quantities", i, "locationId"], "The specified location could not be found.", "INVALID_LOCATION"));
    const l = st.levelOf(q.inventoryItemId, q.locationId);
    if (l && q.changeFromQuantity != null && q.changeFromQuantity !== l.quantities[inp.name]) errs.push(ue(["input", "quantities", i, "changeFromQuantity"], `The specified compare quantity ${q.changeFromQuantity} does not match the current quantity ${l.quantities[inp.name]}.`, "CHANGE_FROM_QUANTITY_STALE"));
  });
  if (errs.length) return payload({ inventoryAdjustmentGroup: null }, errs);
  const out: Rec[] = [];
  const touched = new Set<string>();
  for (const q of inp.quantities as Rec[]) {
    const l = st.ensureLevel(q.inventoryItemId, q.locationId);
    const before = l.quantities[inp.name];
    const delta = q.quantity - before;
    l.quantities.available += delta;
    st.fixLevel(l);
    out.push({ __typename: "InventoryChange", name: inp.name, delta, itemId: q.inventoryItemId, locationId: q.locationId, quantityAfterChange: null, ledgerDocumentUri: null });
    if (inp.name === "available") out.push({ __typename: "InventoryChange", name: "on_hand", delta, itemId: q.inventoryItemId, locationId: q.locationId, quantityAfterChange: null, ledgerDocumentUri: null });
    touched.add(st.get("inventoryItems", q.inventoryItemId)!.variantId);
  }
  for (const vid of touched) { const v = st.get("variants", vid); if (v) st.recomputeProduct(st.get("products", v.productId)!); }
  return payload({ inventoryAdjustmentGroup: groupOf(ctx, inp.reason, inp.referenceDocumentUri ?? null, out) });
}, ["write_inventory"]);

M("inventoryItemUpdate", (_s, a, ctx) => {
  const st = ctx.store;
  const item = st.get("inventoryItems", a.id);
  if (!item) return payload({ inventoryItem: null }, [ue(["id"], "The specified inventory item could not be found.", "INVALID_INVENTORY_ITEM")]);
  const inp = a.input as Rec;
  if (has(inp, "sku")) { item.sku = inp.sku; const v = st.get("variants", item.variantId); if (v) v.sku = inp.sku; }
  if (has(inp, "tracked")) item.tracked = !!inp.tracked;
  if (inp.cost != null) item.unitCost = { __typename: "MoneyV2", amount: toMoneyStr(inp.cost), currencyCode: st.currency };
  item.updatedAt = st.stamp();
  const v = st.get("variants", item.variantId);
  if (v) st.recomputeProduct(st.get("products", v.productId)!);
  return payload({ inventoryItem: item });
}, ["write_inventory"]);

/* ------------------------------ tags ------------------------------ */

function tagTarget(ctx: Ctx, id: string): Rec | undefined {
  const t = ctx.store.typeOf(id);
  return t && ["Product", "Customer", "Order", "DraftOrder", "Article"].includes(t) ? ctx.store.byGid(id) : undefined;
}
const tagScope: Record<string, string> = { Product: "write_products", Customer: "write_customers", Order: "write_orders", DraftOrder: "write_draft_orders", Article: "write_content" };
function tagMutation(add: boolean) {
  return (_s: unknown, a: Rec, ctx: Ctx) => {
    const t = tagTarget(ctx, a.id);
    if (!t) return payload({ node: null }, [ue(["id"], "Invalid id: the resource could not be found or does not support tags", "INVALID")]);
    const type = ctx.store.typeOf(a.id)!;
    if (!scopeGranted(ctx.scopes, tagScope[type]!)) throw accessDenied(add ? "tagsAdd" : "tagsRemove", [tagScope[type]!]);
    const tags = (a.tags as string[]).map((x) => x.trim()).filter(Boolean);
    t.tags = add ? normTags([...t.tags, ...tags]) : t.tags.filter((x: string) => !tags.includes(x));
    t.updatedAt = ctx.store.stamp();
    return payload({ node: t });
  };
}
M("tagsAdd", tagMutation(true));
M("tagsRemove", tagMutation(false));

/* misc used by other modules */
export const _iso = iso;
export const _num = num;
