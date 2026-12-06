// Entity construction shared by mutations and the seed.
import type { MockStore } from "./store.js";
import { gid, money, num, slugify, type Rec } from "./util.js";

export interface OptionValueIn { optionName: string; name: string }
export interface VariantIn {
  price?: string | number | null; compareAtPrice?: string | number | null; sku?: string | null; barcode?: string | null; optionValues?: OptionValueIn[];
  inventoryPolicy?: string | null; taxable?: boolean | null; tracked?: boolean | null; cost?: string | number | null; requiresShipping?: boolean | null;
  quantities?: Array<{ locationId: string; quantity: number }>; at?: string;
}

export function ensureOption(store: MockStore, product: Rec, name: string, value: string): void {
  let o = (product.options as Rec[]).find((x) => x.name === name);
  if (!o) {
    o = { __typename: "ProductOption", id: store.newId("ProductOption"), name, position: product.options.length + 1, values: [], optionValues: [], declared: [], linkedMetafield: null };
    product.options.push(o);
  }
  if (!o.values.includes(value)) o.values.push(value);
}

export function addVariant(store: MockStore, product: Rec, v: VariantIn): Rec {
  const at = v.at ?? store.stamp();
  const ovs = v.optionValues?.length ? v.optionValues : [{ optionName: "Title", name: "Default Title" }];
  // the standalone "Title" option is replaced as soon as real options appear
  if (v.optionValues?.length) product.options = (product.options as Rec[]).filter((o) => !(o.name === "Title" && o.values.length === 1 && o.values[0] === "Default Title" && !ovs.some((x) => x.optionName === "Title")));
  for (const ov of ovs) ensureOption(store, product, ov.optionName, ov.name);
  const position = store.variantsOf(product.id).length + 1;
  const itemId = store.newId("InventoryItem");
  const variantId = store.newId("ProductVariant");
  const title = ovs.map((o) => o.name).join(" / ");
  store.put("inventoryItems", {
    __typename: "InventoryItem", id: itemId, legacyResourceId: itemId.split("/").pop(), sku: v.sku ?? null, tracked: v.tracked ?? true, requiresShipping: v.requiresShipping ?? true,
    unitCost: v.cost != null ? money(num(v.cost), store.currency) : null, variantId, countryCodeOfOrigin: null, harmonizedSystemCode: null, createdAt: at, updatedAt: at,
    trackedEditable: { __typename: "EditableProperty", locked: false, reason: null },
  });
  const variant = store.put("variants", {
    __typename: "ProductVariant", id: variantId, legacyResourceId: variantId.split("/").pop(), productId: product.id, title, displayName: `${product.title} - ${title}`, sku: v.sku ?? null,
    barcode: v.barcode ?? null, price: toMoneyStr(v.price ?? "0.00"), compareAtPrice: v.compareAtPrice != null ? toMoneyStr(v.compareAtPrice) : null, position,
    inventoryPolicy: v.inventoryPolicy ?? "DENY", taxable: v.taxable ?? true, inventoryItemId: itemId, createdAt: at, updatedAt: at, inventoryQuantity: 0,
    selectedOptions: ovs.map((o) => ({ __typename: "SelectedOption", name: o.optionName, value: o.name })), availableForSale: true, requiresComponents: false, showUnitPrice: false,
    sellableOnlineQuantity: 0, taxCode: null,
  });
  for (const loc of store.list("locations")) {
    const lvl = store.ensureLevel(itemId, loc.id);
    const q = v.quantities?.find((x) => x.locationId === loc.id)?.quantity ?? 0;
    lvl.quantities.available = q;
    store.fixLevel(lvl);
  }
  store.recomputeProduct(product);
  return variant;
}

export function toMoneyStr(v: string | number): string {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(2) : String(v);
}

export interface ProductIn {
  title?: string | null; handle?: string | null; status?: string | null; vendor?: string | null; productType?: string | null; tags?: string[] | null; descriptionHtml?: string | null;
  seo?: { title?: string | null; description?: string | null } | null; templateSuffix?: string | null; at?: string; imageUrl?: string | null; giftCard?: boolean | null;
  productOptions?: Array<{ name: string; values?: Array<{ name: string }> | null }> | null;
}

export function createProduct(store: MockStore, input: ProductIn, withDefaultVariant = true): Rec {
  const id = store.newId("Product");
  const at = input.at ?? store.stamp();
  const title = input.title ?? "";
  const p: Rec = {
    __typename: "Product", id, legacyResourceId: id.split("/").pop(), title, handle: store.uniqueHandle("products", input.handle || slugify(title)), status: input.status ?? "ACTIVE",
    vendor: input.vendor ?? "", productType: input.productType ?? "", tags: [...new Set(input.tags ?? [])].sort(), descriptionHtml: input.descriptionHtml ?? "",
    seo: { __typename: "SEO", title: input.seo?.title ?? null, description: input.seo?.description ?? null }, templateSuffix: input.templateSuffix ?? null,
    createdAt: at, updatedAt: at, publishedAt: (input.status ?? "ACTIVE") === "ACTIVE" ? at : null, isGiftCard: !!input.giftCard, options: [], media: [], category: null,
    giftCardTemplateSuffix: null,
  };
  if (input.imageUrl) p.media.push(mediaImage(store, input.imageUrl, title));
  store.put("products", p);
  if (input.productOptions?.length) {
    for (const o of input.productOptions) {
      const vals = (o.values ?? []).map((x) => x.name);
      const opt: Rec = { __typename: "ProductOption", id: store.newId("ProductOption"), name: o.name, position: p.options.length + 1, values: [], optionValues: [], declared: vals, linkedMetafield: null };
      p.options.push(opt);
    }
  }
  if (withDefaultVariant) {
    const first = (input.productOptions ?? []).filter((o) => o.values?.length).map((o) => ({ optionName: o.name, name: o.values![0]!.name }));
    if (!p.options.length) p.options.push({ __typename: "ProductOption", id: store.newId("ProductOption"), name: "Title", position: 1, values: [], optionValues: [], declared: [], linkedMetafield: null });
    addVariant(store, p, { optionValues: first.length ? first : undefined, at });
  }
  store.recomputeProduct(p);
  return p;
}

export function mediaImage(store: MockStore, url: string, alt: string): Rec {
  const id = store.newId("MediaImage");
  return { __typename: "MediaImage", id, alt, mediaContentType: "IMAGE", status: "READY", image: { __typename: "Image", id: store.newId("ImageSource"), url, altText: alt, width: 1024, height: 1024 } };
}

export function removeVariant(store: MockStore, variantId: string): void {
  const v = store.get("variants", variantId);
  if (!v) return;
  for (const l of store.levelsOfItem(v.inventoryItemId)) store.remove("inventoryLevels", l.id);
  store.remove("inventoryItems", v.inventoryItemId);
  store.remove("variants", variantId);
  const p = store.get("products", v.productId);
  if (p) {
    store.variantsOf(p.id).forEach((x, i) => { x.position = i + 1; });
    store.recomputeProduct(p);
  }
}

export function removeProduct(store: MockStore, productId: string): void {
  for (const v of store.variantsOf(productId)) {
    for (const l of store.levelsOfItem(v.inventoryItemId)) store.remove("inventoryLevels", l.id);
    store.remove("inventoryItems", v.inventoryItemId);
    store.remove("variants", v.id);
  }
  for (const c of store.list("collections")) if (!c.ruleSet) c.productIds = c.productIds.filter((x: string) => x !== productId);
  for (const m of store.metafieldsOf(productId)) store.remove("metafields", m.id);
  store.remove("products", productId);
}

export interface CustomerIn {
  firstName?: string | null; lastName?: string | null; email?: string | null; phone?: string | null; tags?: string[] | null; note?: string | null; at?: string;
  address?: Rec | null; marketing?: boolean; taxExempt?: boolean | null; locale?: string | null;
}
export function createCustomer(store: MockStore, input: CustomerIn): Rec {
  const id = store.newId("Customer");
  const at = input.at ?? store.stamp();
  const addr = input.address ? { __typename: "MailingAddress", id: store.newId("MailingAddress"), ...input.address } : null;
  const c: Rec = {
    __typename: "Customer", id, legacyResourceId: id.split("/").pop(), firstName: input.firstName ?? null, lastName: input.lastName ?? null, email: input.email ?? null, phone: input.phone ?? null,
    tags: [...new Set(input.tags ?? [])].sort(), note: input.note ?? null, createdAt: at, updatedAt: at, state: "ENABLED", verifiedEmail: true, taxExempt: !!input.taxExempt, locale: input.locale ?? "en",
    defaultAddress: addr, addresses: addr ? [addr] : [], numberOfOrders: "0", amountSpent: money(0, store.currency), lastOrderId: null, firstOrderId: null,
    emailMarketingConsent: input.email ? { __typename: "CustomerEmailMarketingConsentState", marketingState: input.marketing ? "SUBSCRIBED" : "NOT_SUBSCRIBED", marketingOptInLevel: "SINGLE_OPT_IN", consentUpdatedAt: at } : null,
    smsMarketingConsent: null,
  };
  store.put("customers", c);
  store.recomputeCustomer(c);
  return c;
}

export function createDiscountRecord(store: MockStore, kind: "code" | "automatic", d: Rec): Rec {
  const id = store.newId(kind === "code" ? "DiscountCodeNode" : "DiscountAutomaticNode");
  const rec: Rec = kind === "code" ? { __typename: "DiscountCodeNode", id, codeDiscount: d, discount: d } : { __typename: "DiscountAutomaticNode", id, automaticDiscount: d, discount: d };
  return store.put("discounts", rec);
}

export function summarizeDiscount(d: Rec, currency: string): { summary: string; shortSummary: string } {
  const v = d.customerGets?.value;
  let what = "";
  if (v?.__typename === "DiscountPercentage") what = `${Math.round(num(v.percentage) * 10000) / 100}% off`;
  else if (v?.__typename === "DiscountAmount") what = `${num(v.amount?.amount).toFixed(2)} ${currency} off`;
  const items = d.customerGets?.items?.__typename === "AllDiscountItems" ? "entire order" : "selected items";
  const min = d.minimumRequirement?.__typename === "DiscountMinimumSubtotal" ? ` • Minimum purchase of ${num(d.minimumRequirement.greaterThanOrEqualToSubtotal?.amount).toFixed(2)} ${currency}` : "";
  return { summary: `${what} ${items}${min}`.trim(), shortSummary: what };
}
export const nodeId = (type: string, n: number | string) => gid(type, n);
