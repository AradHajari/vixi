// Snapshot recipes (docs/SHOPIFY.md "versions.ts"): per mutation field, how to read the state it touches, which resources it touches,
// and the inverse mutation that puts the recorded state back. Every read query and inverse document is validated against the
// local 2026-04 SDL in test/shopify-versions.test.ts. Reads select only restorable fields (no updatedAt) so two reads compare equal.
import type { ShopifyChangeEntry } from "@hermes/protocol";
import type { Recipe, TopLevelCall } from "./types";

/** An entry as stored in `shopify_changes.entries` (before/after/inverse/field/target never leave the server). */
export interface StoredEntry extends ShopifyChangeEntry {
  field: string;
  target: string;
  before: unknown;
  after: unknown;
  inverse: { document: string; variables: Record<string, unknown> } | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const gid = (v: unknown): string | null => { const s = str(v); return s && s.startsWith("gid://shopify/") ? s : null; };
const ids = (...v: unknown[]): string[] => [...new Set(v.map(gid).filter((x): x is string => !!x))];
const pick = (from: unknown, keys: string[]): Obj => {
  const o = obj(from);
  return Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
};
const named = (b: unknown, a: unknown, ...keys: string[]) => {
  for (const k of keys) { const v = str(obj(a)[k]) ?? str(obj(b)[k]); if (v) return v; }
  return null;
};
const doc = (document: string, variables: Obj) => ({ document, variables });

/** Reads one record by `query(id)` and returns it under `path`. */
const byId = (queryField: string, selection: string) => (id: string) => ({
  query: `query HermesSnapshot($id: ID!) { ${queryField}(id: $id) { id ${selection} } }`,
  variables: { id },
  path: queryField,
});

const noun = (n: string, ...keys: string[]) => (g: string, before: unknown, after: unknown) => {
  const name = named(before, after, ...keys);
  return name ? `${n} "${name}"` : `${n} ${g.split("/").pop()}`;
};

// ------------------------------------------------------------------------------------------------ products
const PRODUCT_SEL = "title descriptionHtml handle vendor productType tags status templateSuffix seo { title description }";
const productUpdateBack = (before: unknown) => {
  const b = obj(before);
  const seo = obj(b.seo);
  return { ...pick(b, ["id", "title", "descriptionHtml", "handle", "vendor", "productType", "tags", "status", "templateSuffix"]), seo: { title: seo.title ?? null, description: seo.description ?? null } };
};

const productUpdate: Recipe = {
  field: "productUpdate", type: "Product", operation: "update",
  targets: (c) => ids(obj(c.args.product).id, obj(c.args.input).id),
  read: byId("product", PRODUCT_SEL),
  inverse: (g, before) => before ? doc(
    "mutation HermesRestoreProduct($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id } userErrors { field message } } }",
    { product: { ...productUpdateBack(before), id: g } }) : null,
  label: noun("Product", "title"),
};

const productCreate: Recipe = {
  field: "productCreate", type: "Product", operation: "create",
  targets: () => [],
  read: byId("product", PRODUCT_SEL),
  inverse: (g, before, after) => !before && after ? doc(
    "mutation HermesUndoCreateProduct($input: ProductDeleteInput!) { productDelete(input: $input) { deletedProductId userErrors { field message } } }", { input: { id: g } }) : null,
  label: noun("New product", "title"),
};

const productDelete: Recipe = {
  field: "productDelete", type: "Product", operation: "delete",
  targets: (c) => ids(obj(c.args.input).id),
  read: byId("product", "title handle status vendor productType tags"),
  inverse: () => null,
  label: noun("Deleted product", "title"),
};

const productChangeStatus: Recipe = {
  field: "productChangeStatus", type: "Product", operation: "update",
  targets: (c) => ids(c.args.productId),
  read: byId("product", "title status"),
  inverse: (g, before) => before && str(obj(before).status) ? doc(
    "mutation HermesRestoreProductStatus($productId: ID!, $status: ProductStatus!) { productChangeStatus(productId: $productId, status: $status) { product { id status } userErrors { field message } } }",
    { productId: g, status: obj(before).status }) : null,
  label: (g, b, a) => `Status of product "${named(b, a, "title") ?? g}"`,
};

const VARIANT_SEL = "price compareAtPrice barcode taxable inventoryPolicy";
const variantNodes = (v: unknown): Obj[] => arr(obj(obj(v).variants).nodes).filter(isObj);
const productVariantsBulkUpdate: Recipe = {
  field: "productVariantsBulkUpdate", type: "Product", operation: "update",
  targets: (c) => ids(c.args.productId),
  read: (id) => ({
    query: `query HermesSnapshot($id: ID!) { product(id: $id) { id title variants(first: 250) { nodes { id ${VARIANT_SEL} } } } }`,
    variables: { id }, path: "product",
  }),
  inverse: (g, before, after) => {
    const now = new Map(variantNodes(after).map((v) => [String(v.id), JSON.stringify(v)]));
    const changed = variantNodes(before).filter((v) => now.has(String(v.id)) && now.get(String(v.id)) !== JSON.stringify(v));
    if (!changed.length) return null;
    return doc(
      "mutation HermesRestoreVariants($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id } userErrors { field message } } }",
      { productId: g, variants: changed.map((v) => pick(v, ["id", "price", "compareAtPrice", "barcode", "taxable", "inventoryPolicy"])) });
  },
  label: (g, b, a) => `Variants of product "${named(b, a, "title") ?? g}"`,
};

const productVariantsBulkCreate: Recipe = {
  field: "productVariantsBulkCreate", type: "ProductVariant", operation: "create",
  targets: () => [],
  read: (id) => ({ query: "query HermesSnapshot($id: ID!) { productVariant(id: $id) { id title price compareAtPrice barcode product { id title } } }", variables: { id }, path: "productVariant" }),
  inverse: (g, before, after) => {
    const pid = gid(obj(obj(after).product).id);
    return !before && pid ? doc(
      "mutation HermesUndoCreateVariant($productId: ID!, $variantsIds: [ID!]!) { productVariantsBulkDelete(productId: $productId, variantsIds: $variantsIds) { product { id } userErrors { field message } } }",
      { productId: pid, variantsIds: [g] }) : null;
  },
  label: (g, _b, a) => `New variant "${str(obj(a).title) ?? g}"`,
};

// ------------------------------------------------------------------------------------------------ collections, pages, articles
const COLLECTION_SEL = "title descriptionHtml handle sortOrder templateSuffix seo { title description }";
const collectionUpdate: Recipe = {
  field: "collectionUpdate", type: "Collection", operation: "update",
  targets: (c) => ids(obj(c.args.input).id),
  read: byId("collection", COLLECTION_SEL),
  inverse: (g, before) => before ? doc(
    "mutation HermesRestoreCollection($input: CollectionInput!) { collectionUpdate(input: $input) { collection { id } userErrors { field message } } }",
    { input: { ...pick(before, ["title", "descriptionHtml", "handle", "sortOrder", "templateSuffix"]), seo: { title: obj(obj(before).seo).title ?? null, description: obj(obj(before).seo).description ?? null }, id: g } }) : null,
  label: noun("Collection", "title"),
};
const collectionCreate: Recipe = {
  field: "collectionCreate", type: "Collection", operation: "create",
  targets: () => [],
  read: byId("collection", COLLECTION_SEL),
  inverse: (g, before, after) => !before && after ? doc(
    "mutation HermesUndoCreateCollection($input: CollectionDeleteInput!) { collectionDelete(input: $input) { deletedCollectionId userErrors { field message } } }", { input: { id: g } }) : null,
  label: noun("New collection", "title"),
};
const collectionDelete: Recipe = {
  field: "collectionDelete", type: "Collection", operation: "delete",
  targets: (c) => ids(obj(c.args.input).id),
  read: byId("collection", "title handle"), inverse: () => null, label: noun("Deleted collection", "title"),
};

const PAGE_SEL = "title body handle isPublished templateSuffix";
const pageUpdate: Recipe = {
  field: "pageUpdate", type: "Page", operation: "update",
  targets: (c) => ids(c.args.id),
  read: byId("page", PAGE_SEL),
  inverse: (g, before) => before ? doc(
    "mutation HermesRestorePage($id: ID!, $page: PageUpdateInput!) { pageUpdate(id: $id, page: $page) { page { id } userErrors { field message } } }",
    { id: g, page: pick(before, ["title", "body", "handle", "isPublished", "templateSuffix"]) }) : null,
  label: noun("Page", "title"),
};
const pageCreate: Recipe = {
  field: "pageCreate", type: "Page", operation: "create",
  targets: () => [],
  read: byId("page", PAGE_SEL),
  inverse: (g, before, after) => !before && after ? doc(
    "mutation HermesUndoCreatePage($id: ID!) { pageDelete(id: $id) { deletedPageId userErrors { field message } } }", { id: g }) : null,
  label: noun("New page", "title"),
};
const pageDelete: Recipe = {
  field: "pageDelete", type: "Page", operation: "delete",
  targets: (c) => ids(c.args.id),
  read: byId("page", "title handle"), inverse: () => null, label: noun("Deleted page", "title"),
};

const ARTICLE_SEL = "title body summary handle isPublished tags templateSuffix";
const articleUpdate: Recipe = {
  field: "articleUpdate", type: "Article", operation: "update",
  targets: (c) => ids(c.args.id),
  read: byId("article", ARTICLE_SEL),
  inverse: (g, before) => before ? doc(
    "mutation HermesRestoreArticle($id: ID!, $article: ArticleUpdateInput!) { articleUpdate(id: $id, article: $article) { article { id } userErrors { field message } } }",
    { id: g, article: pick(before, ["title", "body", "summary", "handle", "isPublished", "tags", "templateSuffix"]) }) : null,
  label: noun("Article", "title"),
};
const articleCreate: Recipe = {
  field: "articleCreate", type: "Article", operation: "create",
  targets: () => [],
  read: byId("article", ARTICLE_SEL),
  inverse: (g, before, after) => !before && after ? doc(
    "mutation HermesUndoCreateArticle($id: ID!) { articleDelete(id: $id) { deletedArticleId userErrors { field message } } }", { id: g }) : null,
  label: noun("New article", "title"),
};
const articleDelete: Recipe = {
  field: "articleDelete", type: "Article", operation: "delete",
  targets: (c) => ids(c.args.id),
  read: byId("article", "title handle"), inverse: () => null, label: noun("Deleted article", "title"),
};

// ------------------------------------------------------------------------------------------------ discounts
const GETS_SEL = "customerGets { value { ... on DiscountPercentage { percentage } ... on DiscountAmount { amount { amount } appliesOnEachItem } } }";
const getsBack = (d: unknown): Obj | undefined => {
  const value = obj(obj(obj(d).customerGets).value);
  if (typeof value.percentage === "number") return { value: { percentage: value.percentage } };
  if (isObj(value.amount)) return { value: { discountAmount: { amount: obj(value.amount).amount, appliesOnEachItem: value.appliesOnEachItem ?? false } } };
  return undefined;
};
const discountCode = (n: unknown) => obj(obj(n).codeDiscount);
const discountAuto = (n: unknown) => obj(obj(n).automaticDiscount);

const discountCodeBasicUpdate: Recipe = {
  field: "discountCodeBasicUpdate", type: "DiscountCodeNode", operation: "update",
  targets: (c) => ids(c.args.id),
  read: (id) => ({
    query: `query HermesSnapshot($id: ID!) { codeDiscountNode(id: $id) { id codeDiscount { ... on DiscountCodeBasic { title startsAt endsAt usageLimit appliesOncePerCustomer ${GETS_SEL} } } } }`,
    variables: { id }, path: "codeDiscountNode",
  }),
  inverse: (g, before) => {
    const d = discountCode(before);
    if (!str(d.title)) return null;
    const gets = getsBack(d);
    return doc(
      "mutation HermesRestoreDiscount($id: ID!, $input: DiscountCodeBasicInput!) { discountCodeBasicUpdate(id: $id, basicCodeDiscount: $input) { codeDiscountNode { id } userErrors { field message } } }",
      { id: g, input: { ...pick(d, ["title", "startsAt", "endsAt", "usageLimit", "appliesOncePerCustomer"]), ...(gets ? { customerGets: gets } : {}) } });
  },
  label: (g, b, a) => `Discount code "${str(discountCode(a).title) ?? str(discountCode(b).title) ?? g}"`,
};
const discountCodeBasicCreate: Recipe = {
  field: "discountCodeBasicCreate", type: "DiscountCodeNode", operation: "create",
  targets: () => [],
  read: (id) => ({ query: "query HermesSnapshot($id: ID!) { codeDiscountNode(id: $id) { id codeDiscount { ... on DiscountCodeBasic { title startsAt endsAt } } } }", variables: { id }, path: "codeDiscountNode" }),
  inverse: (g, before, after) => !before && after ? doc("mutation HermesUndoCreateDiscount($id: ID!) { discountCodeDelete(id: $id) { deletedCodeDiscountId userErrors { field message } } }", { id: g }) : null,
  label: (g, _b, a) => `New discount code "${str(discountCode(a).title) ?? g}"`,
};
const discountAutomaticBasicUpdate: Recipe = {
  field: "discountAutomaticBasicUpdate", type: "DiscountAutomaticNode", operation: "update",
  targets: (c) => ids(c.args.id),
  read: (id) => ({
    query: `query HermesSnapshot($id: ID!) { automaticDiscountNode(id: $id) { id automaticDiscount { ... on DiscountAutomaticBasic { title startsAt endsAt ${GETS_SEL} } } } }`,
    variables: { id }, path: "automaticDiscountNode",
  }),
  inverse: (g, before) => {
    const d = discountAuto(before);
    if (!str(d.title)) return null;
    const gets = getsBack(d);
    return doc(
      "mutation HermesRestoreAutoDiscount($id: ID!, $input: DiscountAutomaticBasicInput!) { discountAutomaticBasicUpdate(id: $id, automaticBasicDiscount: $input) { automaticDiscountNode { id } userErrors { field message } } }",
      { id: g, input: { ...pick(d, ["title", "startsAt", "endsAt"]), ...(gets ? { customerGets: gets } : {}) } });
  },
  label: (g, b, a) => `Automatic discount "${str(discountAuto(a).title) ?? str(discountAuto(b).title) ?? g}"`,
};
const discountAutomaticBasicCreate: Recipe = {
  field: "discountAutomaticBasicCreate", type: "DiscountAutomaticNode", operation: "create",
  targets: () => [],
  read: (id) => ({ query: "query HermesSnapshot($id: ID!) { automaticDiscountNode(id: $id) { id automaticDiscount { ... on DiscountAutomaticBasic { title startsAt endsAt } } } }", variables: { id }, path: "automaticDiscountNode" }),
  inverse: (g, before, after) => !before && after ? doc("mutation HermesUndoCreateAutoDiscount($id: ID!) { discountAutomaticDelete(id: $id) { deletedAutomaticDiscountId userErrors { field message } } }", { id: g }) : null,
  label: (g, _b, a) => `New automatic discount "${str(discountAuto(a).title) ?? g}"`,
};

// ------------------------------------------------------------------------------------------------ inventory (target "item|location|name")
const invKey = (item: unknown, loc: unknown, name: unknown) => { const i = gid(item), l = gid(loc), n = str(name); return i && l && n ? `${i}|${l}|${n}` : null; };
const invRead = (key: string) => {
  const [item, loc, name] = key.split("|");
  return {
    query: "query HermesSnapshot($item: ID!, $loc: ID!, $names: [String!]!) { inventoryItem(id: $item) { id sku inventoryLevel(locationId: $loc) { id quantities(names: $names) { name quantity } } } }",
    variables: { item, loc, names: [name] }, path: "inventoryItem",
  };
};
const qtyOf = (state: unknown, name: string): number | null => {
  const q = arr(obj(obj(state).inventoryLevel).quantities).filter(isObj).find((x) => x.name === name);
  return q && typeof q.quantity === "number" ? q.quantity : null;
};
const invLabel = (g: string, b: unknown, a: unknown) => `Stock of ${str(obj(a).sku) ?? str(obj(b).sku) ?? g.split("|")[0]!.split("/").pop()}`;

const inventoryAdjustQuantities: Recipe = {
  field: "inventoryAdjustQuantities", type: "InventoryItem", operation: "update",
  targets: (c) => {
    const i = obj(c.args.input);
    return arr(i.changes).filter(isObj).map((x) => invKey(x.inventoryItemId, x.locationId, i.name)).filter((k): k is string => !!k);
  },
  read: invRead,
  inverse: (key, before, after) => {
    const [item, loc, name] = key.split("|");
    const b = qtyOf(before, name!), a = qtyOf(after, name!);
    if (b == null || a == null || b === a) return null;
    return doc(
      "mutation HermesRestoreStock($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message } } }",
      { input: { reason: "correction", name, changes: [{ inventoryItemId: item, locationId: loc, delta: b - a }] } });
  },
  label: invLabel,
};
const inventorySetQuantities: Recipe = {
  field: "inventorySetQuantities", type: "InventoryItem", operation: "update",
  targets: (c) => {
    const i = obj(c.args.input);
    return arr(i.quantities).filter(isObj).map((x) => invKey(x.inventoryItemId, x.locationId, i.name)).filter((k): k is string => !!k);
  },
  read: invRead,
  inverse: (key, before, after) => {
    const [item, loc, name] = key.split("|");
    const b = qtyOf(before, name!), a = qtyOf(after, name!);
    if (b == null || a == null || b === a) return null;
    return doc(
      "mutation HermesRestoreStockSet($input: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message } } }",
      { input: { reason: "correction", name, quantities: [{ inventoryItemId: item, locationId: loc, quantity: b, changeFromQuantity: a }] } });
  },
  label: invLabel,
};

// ------------------------------------------------------------------------------------------------ metafields (target "owner|namespace|key")
const metafieldsSet: Recipe = {
  field: "metafieldsSet", type: "Metafield", operation: "update",
  targets: (c) => arr(c.args.metafields).filter(isObj).map((m) => {
    const o = gid(m.ownerId), k = str(m.key);
    return o && k ? `${o}|${str(m.namespace) ?? ""}|${k}` : null;
  }).filter((x): x is string => !!x),
  read: (target) => {
    const [owner, ns, key] = target.split("|");
    return {
      query: "query HermesSnapshot($id: ID!, $ns: String, $key: String!) { node(id: $id) { id ... on HasMetafields { metafield(namespace: $ns, key: $key) { id namespace key type value } } } }",
      variables: { id: owner, ns: ns || null, key }, path: "node.metafield",
    };
  },
  inverse: (target, before, after) => {
    const [owner] = target.split("|");
    const a = obj(after);
    if (!before) {
      if (!str(a.key)) return null;
      return doc("mutation HermesUndoMetafield($metafields: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $metafields) { deletedMetafields { key namespace } userErrors { field message } } }",
        { metafields: [{ ownerId: owner, namespace: a.namespace, key: a.key }] });
    }
    const b = obj(before);
    return doc("mutation HermesRestoreMetafield($metafields: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $metafields) { metafields { id } userErrors { field message } } }",
      { metafields: [{ ownerId: owner, namespace: b.namespace, key: b.key, type: b.type, value: b.value }] });
  },
  label: (t) => { const [, ns, key] = t.split("|"); return `Metafield ${ns ? `${ns}.` : ""}${key}`; },
};

// ------------------------------------------------------------------------------------------------ orders, customers, tags
const orderUpdate: Recipe = {
  field: "orderUpdate", type: "Order", operation: "update",
  targets: (c) => ids(obj(c.args.input).id),
  read: byId("order", "name note email phone tags customAttributes { key value }"),
  inverse: (g, before) => before ? doc(
    "mutation HermesRestoreOrder($input: OrderInput!) { orderUpdate(input: $input) { order { id } userErrors { field message } } }",
    { input: { id: g, ...pick(before, ["note", "email", "phone", "tags"]), customAttributes: arr(obj(before).customAttributes).filter(isObj).map((a) => ({ key: a.key, value: a.value ?? "" })) } }) : null,
  label: (g, b, a) => `Order ${named(b, a, "name") ?? g}`,
};
const customerUpdate: Recipe = {
  field: "customerUpdate", type: "Customer", operation: "update",
  targets: (c) => ids(obj(c.args.input).id),
  read: byId("customer", "firstName lastName note tags taxExempt"),
  inverse: (g, before) => before ? doc(
    "mutation HermesRestoreCustomer($input: CustomerInput!) { customerUpdate(input: $input) { customer { id } userErrors { field message } } }",
    { input: { id: g, ...pick(before, ["firstName", "lastName", "note", "tags", "taxExempt"]) } }) : null,
  label: (g, b, a) => `Customer ${[named(b, a, "firstName"), named(b, a, "lastName")].filter(Boolean).join(" ") || g}`,
};

const TAG_READ = (id: string) => ({
  query: "query HermesSnapshot($id: ID!) { node(id: $id) { id ... on Product { tags } ... on Customer { tags } ... on Order { tags } ... on Article { tags } ... on DraftOrder { tags } } }",
  variables: { id }, path: "node",
});
const tagsOf = (s: unknown) => arr(obj(s).tags).filter((t): t is string => typeof t === "string");
const tagsAdd: Recipe = {
  field: "tagsAdd", type: "Tags", operation: "update",
  targets: (c) => ids(c.args.id), read: TAG_READ,
  inverse: (g, before, after) => {
    const b = new Set(tagsOf(before));
    const added = tagsOf(after).filter((t) => !b.has(t));
    return added.length ? doc("mutation HermesUndoTagsAdd($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { node { id } userErrors { field message } } }", { id: g, tags: added }) : null;
  },
  label: (g) => `Tags on ${g.split("/").slice(-2).join(" ")}`,
};
const tagsRemove: Recipe = {
  field: "tagsRemove", type: "Tags", operation: "update",
  targets: (c) => ids(c.args.id), read: TAG_READ,
  inverse: (g, before, after) => {
    const a = new Set(tagsOf(after));
    const removed = tagsOf(before).filter((t) => !a.has(t));
    return removed.length ? doc("mutation HermesUndoTagsRemove($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } } }", { id: g, tags: removed }) : null;
  },
  label: (g) => `Tags on ${g.split("/").slice(-2).join(" ")}`,
};

// ------------------------------------------------------------------------------------------------ online store
const urlRedirectUpdate: Recipe = {
  field: "urlRedirectUpdate", type: "UrlRedirect", operation: "update",
  targets: (c) => ids(c.args.id),
  read: byId("urlRedirect", "path target"),
  inverse: (g, before) => before ? doc(
    "mutation HermesRestoreRedirect($id: ID!, $urlRedirect: UrlRedirectInput!) { urlRedirectUpdate(id: $id, urlRedirect: $urlRedirect) { urlRedirect { id } userErrors { field message } } }",
    { id: g, urlRedirect: pick(before, ["path", "target"]) }) : null,
  label: (g, b, a) => `Redirect ${named(b, a, "path") ?? g}`,
};
const urlRedirectCreate: Recipe = {
  field: "urlRedirectCreate", type: "UrlRedirect", operation: "create",
  targets: () => [],
  read: byId("urlRedirect", "path target"),
  inverse: (g, before, after) => !before && after ? doc("mutation HermesUndoCreateRedirect($id: ID!) { urlRedirectDelete(id: $id) { deletedUrlRedirectId userErrors { field message } } }", { id: g }) : null,
  label: (g, _b, a) => `New redirect ${str(obj(a).path) ?? g}`,
};

const MENU_ITEM = "id title type resourceId tags url";
/** Ids of every item in a menu tree. */
const menuIds = (items: unknown, out = new Set<string>()): Set<string> => {
  for (const i of arr(items).filter(isObj)) { if (str(i.id)) out.add(String(i.id)); menuIds(i.items, out); }
  return out;
};
/** Items go back with their old id only while that item still exists; replaced items are created again. */
const menuItemsBack = (items: unknown, alive: Set<string>): Obj[] => arr(items).filter(isObj).map((i) => ({
  ...(str(i.id) && alive.has(String(i.id)) ? { id: i.id } : {}), title: i.title, type: i.type, tags: i.tags ?? [],
  ...(str(i.resourceId) ? { resourceId: i.resourceId } : str(i.url) ? { url: i.url } : {}),
  items: menuItemsBack(i.items, alive),
}));
const menuUpdate: Recipe = {
  field: "menuUpdate", type: "Menu", operation: "update",
  targets: (c) => ids(c.args.id),
  read: (id) => ({
    query: `query HermesSnapshot($id: ID!) { menu(id: $id) { id title handle items { ${MENU_ITEM} items { ${MENU_ITEM} items { ${MENU_ITEM} } } } } }`,
    variables: { id }, path: "menu",
  }),
  inverse: (g, before, after) => before && str(obj(before).title) ? doc(
    "mutation HermesRestoreMenu($id: ID!, $title: String!, $items: [MenuItemUpdateInput!]!) { menuUpdate(id: $id, title: $title, items: $items) { menu { id } userErrors { field message } } }",
    { id: g, title: obj(before).title, items: menuItemsBack(obj(before).items, menuIds(obj(after).items)) }) : null,
  label: noun("Menu", "title"),
};

export const RECIPES: Recipe[] = [
  productUpdate, productCreate, productDelete, productChangeStatus, productVariantsBulkUpdate, productVariantsBulkCreate,
  collectionUpdate, collectionCreate, collectionDelete, pageUpdate, pageCreate, pageDelete, articleUpdate, articleCreate, articleDelete,
  discountCodeBasicUpdate, discountCodeBasicCreate, discountAutomaticBasicUpdate, discountAutomaticBasicCreate,
  inventoryAdjustQuantities, inventorySetQuantities, metafieldsSet, orderUpdate, customerUpdate, tagsAdd, tagsRemove,
  urlRedirectUpdate, urlRedirectCreate, menuUpdate,
];

const byField = new Map(RECIPES.map((r) => [r.field, r]));
export const recipeFor = (field: string): Recipe | undefined => byField.get(field);
export type { TopLevelCall };
