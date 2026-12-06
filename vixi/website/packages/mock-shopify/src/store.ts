// In-memory state of the mock store plus the derived-field logic ("write-through" recompute).
// Records are stored in GraphQL output shape so graphql-js' default resolution works; relations are resolved in resolvers.
import { DAY, gid, iso, money, moneyBag, num, parseGid, round2, stripHtml, type Rec } from "./util.js";

export const TABLES = [
  "products", "variants", "collections", "orders", "customers", "draftOrders", "inventoryItems", "inventoryLevels", "locations",
  "pages", "blogs", "articles", "menus", "redirects", "themes", "markets", "segments", "giftCards", "discounts",
  "fulfillmentOrders", "bulkOperations", "metafields", "metafieldDefinitions", "refunds",
] as const;
export type TableName = (typeof TABLES)[number];

/** GID type name -> table. */
export const TYPE_TABLE: Record<string, TableName> = {
  Product: "products", ProductVariant: "variants", Collection: "collections", Order: "orders", Customer: "customers",
  DraftOrder: "draftOrders", InventoryItem: "inventoryItems", InventoryLevel: "inventoryLevels", Location: "locations",
  Page: "pages", Blog: "blogs", Article: "articles", Menu: "menus", UrlRedirect: "redirects", OnlineStoreTheme: "themes",
  Market: "markets", Segment: "segments", GiftCard: "giftCards", DiscountCodeNode: "discounts", DiscountAutomaticNode: "discounts",
  FulfillmentOrder: "fulfillmentOrders", BulkOperation: "bulkOperations", Metafield: "metafields",
  MetafieldDefinition: "metafieldDefinitions", Refund: "refunds",
};

export const INVENTORY_NAMES = ["available", "committed", "damaged", "incoming", "on_hand", "quality_control", "reserved", "safety_stock"] as const;

export class MockStore {
  tables: Record<TableName, Map<string, Rec>> = Object.fromEntries(TABLES.map((t) => [t, new Map<string, Rec>()])) as any;
  shop: Rec = {};
  translations: Rec[] = [];
  bulkFiles = new Map<string, string>();
  seq = 1_000_000;
  orderSeq = 1000;
  draftSeq = 0;
  /** Unique handle -> already used (per table). */
  constructor(public now: () => number) {}

  /* ---------------- ids & tables ---------------- */
  nextNum(): number { return ++this.seq; }
  newId(type: string): string { return gid(type, this.nextNum()); }
  put<T extends Rec>(table: TableName, rec: T): T { this.tables[table].set(rec.id, rec); return rec; }
  get(table: TableName, id: string | null | undefined): Rec | undefined { return id ? this.tables[table].get(id) : undefined; }
  list(table: TableName): Rec[] { return [...this.tables[table].values()]; }
  remove(table: TableName, id: string): boolean { return this.tables[table].delete(id); }
  /** Resolve any GID to its record. */
  byGid(id: string | null | undefined): Rec | undefined {
    const p = id ? parseGid(id) : null;
    if (!p) return undefined;
    if (p.type === "Shop") return this.shop;
    const t = TYPE_TABLE[p.type];
    return t ? this.tables[t].get(p.raw) : undefined;
  }
  typeOf(id: string): string | null { return parseGid(id)?.type ?? null; }
  stamp(): string { return iso(this.now()); }

  uniqueHandle(table: TableName, base: string, selfId?: string): string {
    const used = new Set(this.list(table).filter((r) => r.id !== selfId).map((r) => r.handle));
    if (!used.has(base)) return base;
    for (let i = 1; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
  }

  /* ---------------- relations ---------------- */
  variantsOf(productId: string): Rec[] {
    return this.list("variants").filter((v) => v.productId === productId).sort((a, b) => a.position - b.position);
  }
  levelsOfItem(itemId: string): Rec[] { return this.list("inventoryLevels").filter((l) => l.itemId === itemId); }
  levelsOfLocation(locId: string): Rec[] { return this.list("inventoryLevels").filter((l) => l.locationId === locId); }
  levelOf(itemId: string, locId: string): Rec | undefined { return this.tables.inventoryLevels.get(levelId(itemId, locId)); }
  collectionsOf(productId: string): Rec[] {
    const p = this.tables.products.get(productId);
    return this.list("collections").filter((c) => p && this.collectionHas(c, p));
  }
  productsOfCollection(c: Rec): Rec[] {
    return this.list("products").filter((p) => this.collectionHas(c, p));
  }
  collectionHas(c: Rec, p: Rec): boolean {
    if (!c.ruleSet) return (c.productIds as string[]).includes(p.id);
    const rules: Rec[] = c.ruleSet.rules ?? [];
    const test = (r: Rec) => {
      const cond = String(r.condition).toLowerCase();
      const vals: string[] = r.column === "TAG" ? p.tags : r.column === "TITLE" ? [p.title] : r.column === "VENDOR" ? [p.vendor] : r.column === "TYPE" ? [p.productType]
        : r.column === "VARIANT_PRICE" ? this.variantsOf(p.id).map((v) => v.price) : [];
      switch (r.relation) {
        case "EQUALS": return vals.some((v) => String(v).toLowerCase() === cond);
        case "NOT_EQUALS": return !vals.some((v) => String(v).toLowerCase() === cond);
        case "CONTAINS": return vals.some((v) => String(v).toLowerCase().includes(cond));
        case "STARTS_WITH": return vals.some((v) => String(v).toLowerCase().startsWith(cond));
        case "GREATER_THAN": return vals.some((v) => num(v) > num(cond));
        case "LESS_THAN": return vals.some((v) => num(v) < num(cond));
        default: return false;
      }
    };
    if (!rules.length) return false;
    return c.ruleSet.appliedDisjunctively ? rules.some(test) : rules.every(test);
  }
  ordersOf(customerId: string): Rec[] { return this.list("orders").filter((o) => o.customerId === customerId); }
  findLineItem(id: string): { order: Rec; item: Rec } | undefined {
    for (const o of this.tables.orders.values()) { const item = o.lineItems.find((l: Rec) => l.id === id); if (item) return { order: o, item }; }
    return undefined;
  }
  metafieldsOf(ownerId: string): Rec[] { return this.list("metafields").filter((m) => m.ownerId === ownerId); }
  primaryLocation(): Rec | undefined { return this.list("locations").find((l) => l.isPrimary) ?? this.list("locations")[0]; }
  get currency(): string { return this.shop.currencyCode ?? "USD"; }

  /* ---------------- derived: inventory / product ---------------- */
  /** on_hand is always the sum of the on-hand components. */
  fixLevel(l: Rec): void {
    const q = l.quantities;
    q.on_hand = q.available + q.committed + q.reserved + q.damaged + q.safety_stock + q.quality_control;
    l.updatedAt = this.stamp();
  }
  ensureLevel(itemId: string, locId: string): Rec {
    let l = this.levelOf(itemId, locId);
    if (!l) {
      l = this.put("inventoryLevels", {
        __typename: "InventoryLevel", id: levelId(itemId, locId), itemId, locationId: locId, isActive: true, canDeactivate: true,
        createdAt: this.stamp(), updatedAt: this.stamp(),
        quantities: { available: 0, on_hand: 0, committed: 0, incoming: 0, reserved: 0, damaged: 0, safety_stock: 0, quality_control: 0 },
      });
    }
    return l;
  }
  recomputeVariant(v: Rec): void {
    const item = this.tables.inventoryItems.get(v.inventoryItemId);
    const qty = this.levelsOfItem(v.inventoryItemId).reduce((s, l) => s + l.quantities.available, 0);
    v.inventoryQuantity = qty;
    v.sellableOnlineQuantity = Math.max(0, qty);
    v.availableForSale = !item?.tracked || qty > 0 || v.inventoryPolicy === "CONTINUE";
    v.displayName = `${this.tables.products.get(v.productId)?.title ?? ""} - ${v.title}`;
    if (item) { item.sku = v.sku ?? null; }
  }
  recomputeProduct(p: Rec): void {
    const vs = this.variantsOf(p.id);
    for (const v of vs) this.recomputeVariant(v);
    const prices = vs.map((v) => num(v.price));
    const cmp = vs.filter((v) => v.compareAtPrice != null).map((v) => num(v.compareAtPrice));
    const cur = this.currency;
    p.priceRangeV2 = { __typename: "ProductPriceRangeV2", minVariantPrice: money(prices.length ? Math.min(...prices) : 0, cur), maxVariantPrice: money(prices.length ? Math.max(...prices) : 0, cur) };
    p.compareAtPriceRange = cmp.length ? { __typename: "ProductCompareAtPriceRange", minVariantCompareAtPrice: money(Math.min(...cmp), cur), maxVariantCompareAtPrice: money(Math.max(...cmp), cur) } : null;
    p.variantsCount = { __typename: "Count", count: vs.length, precision: "EXACT" };
    p.totalVariants = vs.length;
    p.totalInventory = vs.reduce((s, v) => s + (this.tables.inventoryItems.get(v.inventoryItemId)?.tracked ? v.inventoryQuantity : 0), 0);
    p.tracksInventory = vs.some((v) => this.tables.inventoryItems.get(v.inventoryItemId)?.tracked);
    p.hasOnlyDefaultVariant = vs.length === 1 && vs[0]!.title === "Default Title";
    p.hasOutOfStockVariants = vs.some((v) => this.tables.inventoryItems.get(v.inventoryItemId)?.tracked && v.inventoryQuantity <= 0);
    p.description = stripHtml(p.descriptionHtml ?? "");
    p.descriptionHtml = p.descriptionHtml ?? "";
    p.mediaCount = { __typename: "Count", count: (p.media ?? []).length, precision: "EXACT" };
    p.featuredMedia = (p.media ?? [])[0] ?? null;
    p.featuredImage = p.featuredMedia?.image ?? null;
    p.isGiftCard = !!p.isGiftCard;
    p.onlineStoreUrl = p.status === "ACTIVE" ? `https://${this.shop.myshopifyDomain}/products/${p.handle}` : null;
    p.onlineStorePreviewUrl = `https://${this.shop.myshopifyDomain}/products/${p.handle}`;
    // options derived from variants
    const opts: Rec[] = p.options ?? [];
    for (const o of opts) {
      const used = new Set(vs.map((v) => (v.selectedOptions as Rec[]).find((s) => s.name === o.name)?.value).filter(Boolean));
      o.values = [...new Set([...(o.values ?? []).filter((x: string) => used.has(x) || (o.declared ?? []).includes(x)), ...used])];
      o.optionValues = o.values.map((name: string, i: number) => ({ __typename: "ProductOptionValue", id: gid("ProductOptionValue", `${o.id.split("/").pop()}${i}`), name, hasVariants: used.has(name) }));
    }
    p.updatedAt = this.stamp();
  }

  /* ---------------- derived: orders ---------------- */
  recomputeOrder(o: Rec): void {
    const cur: string = o.currencyCode;
    const li: Rec[] = o.lineItems;
    const refunds = this.list("refunds").filter((r) => r.orderId === o.id);
    for (const l of li) {
      l.refundedQuantity = refunds.reduce((s, r) => s + r.refundLineItems.filter((x: Rec) => x.lineItemId === l.id).reduce((a: number, x: Rec) => a + x.quantity, 0), 0);
      l.currentQuantity = l.quantity - l.refundedQuantity;
      l.refundableQuantity = l.currentQuantity;
      l.unfulfilledQuantity = Math.max(0, l.currentQuantity - l.fulfilledQuantity);
      l.nonFulfillableQuantity = l.refundedQuantity;
      l.originalUnitPriceSet = moneyBag(l.unitPrice, cur);
      l.discountedUnitPriceSet = moneyBag(l.unitPrice - (l.discountAllocation ?? 0) / Math.max(1, l.quantity), cur);
      l.originalTotalSet = moneyBag(l.unitPrice * l.quantity, cur);
      l.discountedTotalSet = moneyBag(l.unitPrice * l.quantity - (l.discountAllocation ?? 0), cur);
      l.name = l.variantTitle && l.variantTitle !== "Default Title" ? `${l.title} - ${l.variantTitle}` : l.title;
    }
    const subtotal = li.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
    const discounts = o.discountTotal ?? 0;
    const shipping = o.shippingPrice ?? 0;
    const taxRate = o.taxRate ?? 0;
    const tax = round2((subtotal - discounts + shipping) * taxRate);
    const total = round2(subtotal - discounts + shipping + tax);
    const tx: Rec[] = o.transactions;
    const ok = (t: Rec, ...k: string[]) => t.status === "SUCCESS" && k.includes(t.kind);
    const received = round2(tx.filter((t) => ok(t, "SALE", "CAPTURE")).reduce((s, t) => s + t.amount, 0));
    const refunded = round2(tx.filter((t) => ok(t, "REFUND")).reduce((s, t) => s + t.amount, 0));
    const authorized = tx.filter((t) => ok(t, "AUTHORIZATION"));
    const capturable = round2(authorized.reduce((s, a) => s + a.amount - tx.filter((c) => c.kind === "CAPTURE" && c.status === "SUCCESS" && c.parentId === a.id).reduce((x, c) => x + c.amount, 0), 0));
    let status: string;
    if (o.voided) status = "VOIDED";
    else if (received > 0 && refunded >= received - 0.004) status = "REFUNDED";
    else if (refunded > 0) status = "PARTIALLY_REFUNDED";
    else if (total === 0 || received >= total - 0.004) status = "PAID";
    else if (received > 0) status = "PARTIALLY_PAID";
    else if (capturable > 0) status = "AUTHORIZED";
    else status = "PENDING";
    o.displayFinancialStatus = status;
    o.fullyPaid = status === "PAID" || status === "REFUNDED" || status === "PARTIALLY_REFUNDED";
    o.unpaid = received <= 0 && status !== "REFUNDED";
    o.capturable = capturable > 0;
    o.totalCapturableSet = moneyBag(capturable, cur);
    o.subtotalPriceSet = moneyBag(subtotal - discounts, cur);
    o.totalDiscountsSet = moneyBag(discounts, cur);
    o.totalShippingPriceSet = moneyBag(shipping, cur);
    o.totalTaxSet = moneyBag(tax, cur);
    o.totalPriceSet = moneyBag(total, cur);
    o.totalReceivedSet = moneyBag(received, cur);
    o.totalRefundedSet = moneyBag(refunded, cur);
    o.netPaymentSet = moneyBag(received - refunded, cur);
    o.totalOutstandingSet = moneyBag(Math.max(0, total - received), cur);
    o.currentTotalPriceSet = moneyBag(Math.max(0, total - refunded), cur);
    o.currentSubtotalPriceSet = moneyBag(li.reduce((s, l) => s + l.unitPrice * l.currentQuantity, 0) - discounts, cur);
    o.currentTotalTaxSet = moneyBag(tax, cur);
    o.currentSubtotalLineItemsQuantity = li.reduce((s, l) => s + l.currentQuantity, 0);
    o.subtotalLineItemsQuantity = li.reduce((s, l) => s + l.quantity, 0);
    o.refundable = refunded < received - 0.004;
    const ship = li.filter((l) => l.requiresShipping !== false && l.currentQuantity > 0);
    const fulfilled = ship.reduce((s, l) => s + Math.min(l.fulfilledQuantity, l.currentQuantity), 0);
    const need = ship.reduce((s, l) => s + l.currentQuantity, 0);
    o.displayFulfillmentStatus = need > 0 && fulfilled >= need ? "FULFILLED" : fulfilled > 0 ? "PARTIALLY_FULFILLED" : need === 0 && li.length && li.every((l) => l.fulfilledQuantity > 0) ? "FULFILLED" : "UNFULFILLED";
    o.closed = !!o.closedAt;
    o.refunds = refunds;
    o.updatedAt = this.stamp();
    o.currentTotalWeight = "0";
    if (o.customerId) { const c = this.tables.customers.get(o.customerId); if (c) this.recomputeCustomer(c); }
  }
  recomputeCustomer(c: Rec): void {
    const os = this.ordersOf(c.id).filter((o) => !o.cancelledAt || true).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    c.numberOfOrders = String(os.length);
    const spent = os.reduce((s, o) => s + num(o.totalReceivedSet?.shopMoney.amount) - num(o.totalRefundedSet?.shopMoney.amount), 0);
    c.amountSpent = money(spent, this.currency);
    c.lastOrderId = os.at(-1)?.id ?? null;
    c.firstOrderId = os[0]?.id ?? null;
    c.displayName = [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || c.phone || "";
    c.canDelete = os.length === 0;
  }
  recomputeDraft(d: Rec): void {
    const cur = d.currencyCode;
    let sub = 0;
    for (const l of d.lineItems as Rec[]) {
      const disc = l.appliedDiscountAmount ?? 0;
      l.originalUnitPriceSet = moneyBag(l.unitPrice, cur);
      l.originalTotalSet = moneyBag(l.unitPrice * l.quantity, cur);
      l.discountedTotalSet = moneyBag(l.unitPrice * l.quantity - disc, cur);
      l.totalDiscountSet = moneyBag(disc, cur);
      l.name = l.title;
      sub += l.unitPrice * l.quantity - disc;
    }
    const orderDisc = d.discountTotal ?? 0;
    const shipping = d.shippingPrice ?? 0;
    const tax = round2((sub - orderDisc + shipping) * (d.taxRate ?? 0));
    d.subtotalPriceSet = moneyBag(sub - orderDisc, cur);
    d.totalDiscountsSet = moneyBag(orderDisc, cur);
    d.totalShippingPriceSet = moneyBag(shipping, cur);
    d.totalTaxSet = moneyBag(tax, cur);
    d.totalPriceSet = moneyBag(round2(sub - orderDisc + shipping + tax), cur);
    d.taxesIncluded = false;
    d.updatedAt = this.stamp();
  }

  /* ---------------- order construction (seed, draftOrderComplete, tests) ---------------- */
  insertOrder(spec: {
    customerId?: string | null; email?: string | null; lineItems: Array<{ variantId?: string | null; title?: string; quantity: number; unitPrice?: number; sku?: string | null; discount?: number; requiresShipping?: boolean }>;
    shippingPrice?: number; taxRate?: number; discountTotal?: number; discountCodes?: string[]; financial?: "paid" | "pending" | "authorized"; fulfilled?: boolean;
    createdAt?: number; tags?: string[]; note?: string | null; shippingAddress?: Rec | null; commitInventory?: boolean; test?: boolean; name?: string; sourceName?: string; currencyCode?: string;
  }): Rec {
    const cur = spec.currencyCode ?? this.currency;
    const at = iso(spec.createdAt ?? this.now());
    const id = this.newId("Order");
    const number = ++this.orderSeq;
    const customer = spec.customerId ? this.tables.customers.get(spec.customerId) : undefined;
    const lineItems = spec.lineItems.map((li) => {
      const v = li.variantId ? this.tables.variants.get(li.variantId) : undefined;
      const p = v ? this.tables.products.get(v.productId) : undefined;
      return {
        __typename: "LineItem", id: this.newId("LineItem"), title: li.title ?? p?.title ?? "Custom item", variantTitle: v && v.title !== "Default Title" ? v.title : null,
        quantity: li.quantity, currentQuantity: li.quantity, fulfilledQuantity: 0, refundedQuantity: 0, sku: v?.sku ?? li.sku ?? null, variantId: v?.id ?? null, productId: p?.id ?? null,
        vendor: p?.vendor ?? null, unitPrice: li.unitPrice ?? (v ? num(v.price) : 0), discountAllocation: li.discount ?? 0, taxable: true,
        requiresShipping: li.requiresShipping ?? true, isGiftCard: false, merchantEditable: true,
      } as Rec;
    });
    const o: Rec = {
      __typename: "Order", id, legacyResourceId: String(id.split("/").pop()), name: spec.name ?? `#${number}`, number, createdAt: at, processedAt: at, updatedAt: at,
      cancelledAt: null, cancelReason: null, closedAt: null, email: spec.email ?? customer?.email ?? null, phone: null, note: spec.note ?? null, tags: spec.tags ?? [],
      customerId: spec.customerId ?? null, currencyCode: cur, presentmentCurrencyCode: cur, lineItems, shippingPrice: spec.shippingPrice ?? 0, taxRate: spec.taxRate ?? 0,
      discountTotal: spec.discountTotal ?? 0, discountCodes: spec.discountCodes ?? [], transactions: [], fulfillments: [], shippingAddress: spec.shippingAddress ?? customer?.defaultAddress ?? null,
      billingAddress: spec.shippingAddress ?? customer?.defaultAddress ?? null, confirmed: true, test: !!spec.test, sourceName: spec.sourceName ?? "web", voided: false,
      displayAddress: null, riskLevel: "LOW", paymentGatewayNames: ["bogus"], customAttributes: [],
    };
    this.put("orders", o);
    this.recomputeOrder(o);
    const total = num(o.totalPriceSet.shopMoney.amount);
    const fin = spec.financial ?? "paid";
    if (fin === "paid" || fin === "authorized") {
      const parent = this.newId("OrderTransaction");
      o.transactions.push({ __typename: "OrderTransaction", id: parent, kind: fin === "paid" ? "SALE" : "AUTHORIZATION", status: "SUCCESS", gateway: "bogus", amount: total, currencyCode: cur, processedAt: at, createdAt: at, parentId: null, test: !!spec.test, errorCode: null });
    }
    if (spec.commitInventory) for (const l of lineItems) this.commitInventory(l.variantId, l.quantity);
    // fulfillment order at the primary location
    const loc = this.primaryLocation();
    const shippable = lineItems.filter((l) => l.requiresShipping);
    if (shippable.length && loc) {
      const fo = this.put("fulfillmentOrders", {
        __typename: "FulfillmentOrder", id: this.newId("FulfillmentOrder"), orderId: id, status: "OPEN", requestStatus: "UNSUBMITTED", assignedLocationId: loc.id,
        createdAt: at, updatedAt: at, fulfillAt: at, fulfillmentIds: [] as string[],
        lineItems: shippable.map((l) => ({ __typename: "FulfillmentOrderLineItem", id: this.newId("FulfillmentOrderLineItem"), lineItemId: l.id, totalQuantity: l.quantity, remainingQuantity: l.quantity, sku: l.sku, productTitle: l.title, variantTitle: l.variantTitle })),
      });
      if (spec.fulfilled) this.fulfillOrderItems(o, fo, null, { at });
    }
    this.recomputeOrder(o);
    return o;
  }
  /** Mark fulfillment-order lines fulfilled (all, or `picks` = [{id (FO line item id), quantity}]) and create the Fulfillment. */
  fulfillOrderItems(o: Rec, fo: Rec, picks: Array<{ id: string; quantity: number }> | null, opts: { at?: string; tracking?: Rec | null } = {}): Rec {
    const at = opts.at ?? this.stamp();
    const lines: Rec[] = [];
    for (const fl of fo.lineItems as Rec[]) {
      const q = picks ? (picks.find((p) => p.id === fl.id)?.quantity ?? 0) : fl.remainingQuantity;
      if (q <= 0) continue;
      fl.remainingQuantity -= q;
      const li = o.lineItems.find((l: Rec) => l.id === fl.lineItemId);
      if (li) { li.fulfilledQuantity += q; this.consumeCommitted(li.variantId, q); }
      lines.push({ __typename: "FulfillmentLineItem", id: this.newId("FulfillmentLineItem"), quantity: q, lineItemId: fl.lineItemId });
    }
    const f: Rec = {
      __typename: "Fulfillment", id: this.newId("Fulfillment"), legacyResourceId: "0", status: "SUCCESS", displayStatus: "FULFILLED", createdAt: at, updatedAt: at,
      deliveredAt: null, estimatedDeliveryAt: null, inTransitAt: null, name: `${o.name}-F${o.fulfillments.length + 1}`, orderId: o.id, fulfillmentOrderId: fo.id,
      trackingInfo: opts.tracking ? [opts.tracking] : [], fulfillmentLineItems: lines, totalQuantity: lines.reduce((s, l) => s + l.quantity, 0), requiresShipping: true,
    };
    o.fulfillments.push(f);
    fo.fulfillmentIds.push(f.id);
    fo.status = fo.lineItems.every((l: Rec) => l.remainingQuantity === 0) ? "CLOSED" : "IN_PROGRESS";
    fo.updatedAt = at;
    this.recomputeOrder(o);
    return f;
  }
  commitInventory(variantId: string | null | undefined, qty: number): void {
    const v = variantId ? this.tables.variants.get(variantId) : undefined;
    const item = v ? this.tables.inventoryItems.get(v.inventoryItemId) : undefined;
    if (!v || !item?.tracked) return;
    let left = qty;
    for (const l of this.levelsOfItem(item.id)) {
      const take = Math.min(left, Math.max(0, l.quantities.available));
      l.quantities.available -= take; l.quantities.committed += take; left -= take; this.fixLevel(l);
      if (!left) break;
    }
    const first = this.levelsOfItem(item.id)[0];
    if (left && first) { first.quantities.available -= left; first.quantities.committed += left; this.fixLevel(first); }
    this.recomputeProduct(this.tables.products.get(v.productId)!);
  }
  consumeCommitted(variantId: string | null | undefined, qty: number): void {
    const v = variantId ? this.tables.variants.get(variantId) : undefined;
    const item = v ? this.tables.inventoryItems.get(v.inventoryItemId) : undefined;
    if (!v || !item?.tracked) return;
    let left = qty;
    for (const l of this.levelsOfItem(item.id)) {
      const take = Math.min(left, l.quantities.committed);
      l.quantities.committed -= take; left -= take; this.fixLevel(l);
      if (!left) break;
    }
  }
  restock(variantId: string | null | undefined, qty: number, locationId?: string | null): void {
    const v = variantId ? this.tables.variants.get(variantId) : undefined;
    const item = v ? this.tables.inventoryItems.get(v.inventoryItemId) : undefined;
    if (!v || !item?.tracked) return;
    const loc = (locationId && this.tables.locations.get(locationId)) || this.primaryLocation();
    if (!loc) return;
    const l = this.ensureLevel(item.id, loc.id);
    l.quantities.available += qty; this.fixLevel(l);
    this.recomputeProduct(this.tables.products.get(v.productId)!);
  }

  /** Test helper: ISO timestamp n days before now. */
  daysAgo(n: number): number { return this.now() - n * DAY; }
}

export function levelId(itemId: string, locId: string): string {
  return `gid://shopify/InventoryLevel/${itemId.split("/").pop()}${locId.split("/").pop()}?inventory_item_id=${itemId.split("/").pop()}`;
}
