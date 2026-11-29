// Seeds: "empty" (a fresh shop: shop record, a location, a theme, default menus/blog/market) and "demo" (a busy little store).
import { addVariant, createCustomer, createDiscountRecord, createProduct, mediaImage, summarizeDiscount } from "./domain.js";
import { applyRefund } from "./refund.js";
import { MockStore, TABLES } from "./store.js";
import { DAY, iso, money, num, prng, slugify, type Rec } from "./util.js";

export function seedStore(store: MockStore, kind: "empty" | "demo", shopDomain: string): void {
  for (const t of TABLES) store.tables[t].clear();
  store.translations = [];
  store.bulkFiles.clear();
  store.seq = 1_000_000;
  store.orderSeq = 1000;
  store.draftSeq = 0;
  baseline(store, shopDomain);
  if (kind === "demo") demo(store);
}

function address(over: Rec = {}): Rec {
  return { __typename: "MailingAddress", address1: "123 Main St", address2: null, city: "Brooklyn", province: "New York", provinceCode: "NY", country: "United States", countryCodeV2: "US", zip: "11201", phone: null, ...over };
}

function baseline(store: MockStore, domain: string): void {
  const at = iso(store.now() - 400 * DAY);
  const shopId = "gid://shopify/Shop/1000";
  store.shop = {
    __typename: "Shop", id: shopId, name: "Demo Store", email: "owner@demo-store.example", contactEmail: "owner@demo-store.example", customerEmail: "support@demo-store.example",
    myshopifyDomain: domain, url: `https://${domain}`, currencyCode: "USD", ianaTimezone: "America/New_York", timezoneAbbreviation: "EST", weightUnit: "POUNDS",
    description: "A mock store for Vixi AI", createdAt: at, setupRequired: false, taxesIncluded: false, taxShipping: false, checkoutApiSupported: true, transactionalSmsDisabled: false,
    plan: { __typename: "ShopPlan", displayName: "Basic", partnerDevelopment: false, shopifyPlus: false },
    primaryDomain: { __typename: "Domain", id: "gid://shopify/Domain/1", host: domain, url: `https://${domain}`, sslEnabled: true },
    billingAddress: address({ id: "gid://shopify/ShopAddress/1", company: "Demo Store LLC" }),
    shopAddress: address({ id: "gid://shopify/ShopAddress/1", company: "Demo Store LLC", formatted: ["Demo Store LLC", "123 Main St", "Brooklyn NY 11201", "United States"] }),
    enabledPresentmentCurrencies: ["USD", "CAD"], currencyFormats: { __typename: "CurrencyFormats", moneyFormat: "${{amount}}", moneyWithCurrencyFormat: "${{amount}} USD", moneyInEmailsFormat: "${{amount}}", moneyWithCurrencyInEmailsFormat: "${{amount}} USD" },
    features: { __typename: "ShopFeatures", storefront: true, giftCards: true, multiLocation: true, bundles: false, reports: true },
    resourceLimits: { __typename: "ShopResourceLimits", locationLimit: 1000, maxProductVariants: 2048, maxProductOptions: 3, redirectLimitReached: false },
  };
  const mk = (name: string, primary: boolean, city: string): Rec => store.put("locations", {
    __typename: "Location", id: store.newId("Location"), name, isActive: true, isPrimary: primary, fulfillsOnlineOrders: true, shipsInventory: true, hasActiveInventory: true, hasUnfulfilledOrders: false,
    createdAt: at, updatedAt: at, activatable: false, deactivatable: !primary, deletable: false, addressVerified: true, isFulfillmentService: false, deactivatedAt: null,
    address: { __typename: "LocationAddress", address1: "1 Warehouse Way", city, province: "New York", provinceCode: "NY", country: "United States", countryCode: "US", zip: "11201", formatted: [name, city] },
  });
  mk("Main Warehouse", true, "Brooklyn");
  store.put("themes", {
    __typename: "OnlineStoreTheme", id: store.newId("OnlineStoreTheme"), name: "Dawn", role: "MAIN", processing: false, processingFailed: false, prefix: "/cdn/shop/t/1", themeStoreId: 887, createdAt: at, updatedAt: at,
    files: [
      themeFile("layout/theme.liquid", "<!doctype html>\n<html>{{ content_for_layout }}</html>\n"),
      themeFile("templates/index.json", "{\"sections\":{},\"order\":[]}"),
      themeFile("config/settings_data.json", "{\"current\":{}}"),
      themeFile("sections/header.liquid", "<header>{{ shop.name }}</header>"),
    ],
  });
  store.put("markets", market(store, "Primary", "us", true, ["US"], at));
  store.put("menus", { __typename: "Menu", id: store.newId("Menu"), title: "Main menu", handle: "main-menu", isDefault: true, items: [menuItem(store, "Home", "FRONTPAGE", "/"), menuItem(store, "Catalog", "CATALOG", "/collections/all")] });
  store.put("menus", { __typename: "Menu", id: store.newId("Menu"), title: "Footer menu", handle: "footer", isDefault: true, items: [menuItem(store, "Search", "SEARCH", "/search")] });
  store.put("blogs", { __typename: "Blog", id: store.newId("Blog"), title: "News", handle: "news", commentPolicy: "MODERATED", createdAt: at, updatedAt: at, tags: [], templateSuffix: null });
}

function themeFile(filename: string, content: string): Rec {
  return { __typename: "OnlineStoreThemeFile", filename, size: content.length, checksumMd5: null, contentType: "text/plain", createdAt: null, updatedAt: null, body: { __typename: "OnlineStoreThemeFileBodyText", content } };
}
export function menuItem(store: MockStore, title: string, type: string, url: string | null, resourceId: string | null = null, items: Rec[] = []): Rec {
  return { __typename: "MenuItem", id: store.newId("MenuItem"), title, type, url, resourceId, tags: [], items };
}
function market(store: MockStore, name: string, handle: string, primary: boolean, countries: string[], at: string): Rec {
  return {
    __typename: "Market", id: store.newId("Market"), name, handle, status: "ACTIVE", enabled: true, primary, type: "REGION", createdAt: at, updatedAt: at,
    currencySettings: { __typename: "MarketCurrencySettings", baseCurrency: { __typename: "CurrencySetting", currencyCode: "USD", currencyName: "United States Dollar", enabled: true }, localCurrencies: false, roundingEnabled: true },
    regions: countries.map((c) => ({ __typename: "MarketRegionCountry", id: store.newId("MarketRegionCountry"), name: c, code: c, currency: { __typename: "CurrencySetting", currencyCode: c === "CA" ? "CAD" : "USD" } })),
    conditions: { __typename: "MarketConditions", regionsCondition: { __typename: "RegionsCondition", applicationLevel: "SPECIFIED", regions: countries.map((c) => ({ __typename: "MarketRegionCountry", code: c, name: c })) } },
  };
}

/* ------------------------------ demo ------------------------------ */

const FIRST = ["Ava", "Liam", "Noah", "Emma", "Olivia", "Mason", "Sophia", "Lucas", "Mia", "Ethan", "Isabella", "Logan", "Amelia", "James", "Harper", "Henry", "Ella", "Jack", "Grace", "Owen"];
const LAST = ["Nguyen", "Patel", "Garcia", "Kim", "Johnson", "Okafor", "Silva", "Brown", "Martin", "Rossi", "Chen", "Davis", "Lopez", "Wilson", "Khan", "Moore"];

interface PSpec { t: string; vendor: string; type: string; price: number; tags?: string[]; col: number; opts: [string, string[]] | null; status?: "ACTIVE" | "DRAFT" | "ARCHIVED"; noDesc?: boolean; noImage?: boolean; stock?: "out" | "low" | "none"; cmp?: number; untracked?: boolean }
const PRODUCTS: PSpec[] = [
  { t: "Classic Tee", vendor: "Vixi AI Goods", type: "T-Shirt", price: 28, tags: ["apparel", "bestseller"], col: 0, opts: ["Size", ["S", "M", "L"]] },
  { t: "Heavyweight Hoodie", vendor: "Vixi AI Goods", type: "Hoodie", price: 68, tags: ["apparel", "winter"], col: 0, opts: ["Size", ["S", "M", "L"]], stock: "low" },
  { t: "Logo Cap", vendor: "Vixi AI Goods", type: "Hat", price: 24, tags: ["apparel"], col: 0, opts: ["Color", ["Black", "Sand"]] },
  { t: "Crewneck Sweatshirt", vendor: "Vixi AI Goods", type: "Sweatshirt", price: 58, tags: ["apparel", "sale"], col: 0, opts: ["Size", ["S", "M", "L"]], cmp: 75 },
  { t: "Linen Shirt", vendor: "North Loom", type: "Shirt", price: 84, tags: ["apparel", "summer"], col: 0, opts: ["Size", ["S", "M", "L"]], noDesc: true },
  { t: "Organic Socks 3-Pack", vendor: "North Loom", type: "Socks", price: 18, tags: ["apparel"], col: 0, opts: ["Size", ["M", "L"]] },
  { t: "Rain Jacket", vendor: "Peak Supply", type: "Jacket", price: 129, tags: ["apparel", "outdoor"], col: 0, opts: ["Size", ["S", "M", "L"]], stock: "out" },
  { t: "Merino Beanie", vendor: "North Loom", type: "Hat", price: 32, tags: ["apparel", "winter", "sale"], col: 0, opts: ["Color", ["Grey", "Navy"]], cmp: 40 },
  { t: "Stoneware Mug", vendor: "Clay & Co", type: "Mug", price: 22, tags: ["home", "bestseller"], col: 1, opts: ["Color", ["White", "Black"]] },
  { t: "Soy Candle", vendor: "Clay & Co", type: "Candle", price: 26, tags: ["home", "gift"], col: 1, opts: ["Scent", ["Cedar", "Citrus", "Vanilla"]], stock: "low" },
  { t: "Wool Blanket", vendor: "North Loom", type: "Blanket", price: 120, tags: ["home", "winter"], col: 1, opts: ["Color", ["Oat", "Charcoal"]] },
  { t: "Linen Napkins Set", vendor: "North Loom", type: "Napkins", price: 38, tags: ["home"], col: 1, opts: ["Color", ["Natural", "Sage"]], noImage: true },
  { t: "Ceramic Planter", vendor: "Clay & Co", type: "Planter", price: 34, tags: ["home", "garden"], col: 1, opts: ["Size", ["Small", "Large"]], noDesc: true, noImage: true },
  { t: "Glass Carafe", vendor: "Clay & Co", type: "Carafe", price: 29, tags: ["home"], col: 1, opts: null, status: "DRAFT" },
  { t: "Wall Calendar", vendor: "Vixi AI Goods", type: "Stationery", price: 16, tags: ["home", "stationery"], col: 1, opts: null, untracked: true },
  { t: "Canvas Tote", vendor: "Vixi AI Goods", type: "Bag", price: 20, tags: ["accessories", "bestseller"], col: 2, opts: ["Color", ["Natural", "Black"]] },
  { t: "Leather Wallet", vendor: "Peak Supply", type: "Wallet", price: 64, tags: ["accessories", "gift"], col: 2, opts: ["Color", ["Tan", "Black"]], stock: "low" },
  { t: "Phone Case", vendor: "Peak Supply", type: "Case", price: 25, tags: ["accessories", "sale"], col: 2, opts: ["Model", ["Phone 14", "Phone 15", "Phone 16"]], cmp: 32 },
  { t: "Enamel Pin Set", vendor: "Vixi AI Goods", type: "Pins", price: 14, tags: ["accessories", "gift"], col: 2, opts: null, noDesc: true },
  { t: "Silk Scarf", vendor: "North Loom", type: "Scarf", price: 72, tags: ["accessories", "gift"], col: 2, opts: ["Color", ["Rose", "Indigo"]], status: "ARCHIVED" },
  { t: "Keychain", vendor: "Vixi AI Goods", type: "Keychain", price: 9, tags: ["accessories"], col: 2, opts: null, stock: "out" },
  { t: "Polarized Sunglasses", vendor: "Peak Supply", type: "Sunglasses", price: 95, tags: ["accessories", "summer"], col: 2, opts: ["Color", ["Tortoise", "Black"]] },
  { t: "Insulated Bottle", vendor: "Peak Supply", type: "Bottle", price: 36, tags: ["outdoor", "bestseller"], col: 3, opts: ["Size", ["16oz", "24oz", "32oz"]] },
  { t: "Daypack", vendor: "Peak Supply", type: "Backpack", price: 98, tags: ["outdoor"], col: 3, opts: ["Color", ["Olive", "Black"]] },
  { t: "Camp Mug", vendor: "Peak Supply", type: "Mug", price: 18, tags: ["outdoor", "sale"], col: 3, opts: null, cmp: 24 },
  { t: "Trail Towel", vendor: "Peak Supply", type: "Towel", price: 21, tags: ["outdoor"], col: 3, opts: ["Size", ["Regular", "Large"]], noDesc: true },
  { t: "Headlamp", vendor: "Peak Supply", type: "Light", price: 42, tags: ["outdoor"], col: 3, opts: null, status: "DRAFT" },
  { t: "Sampler Box", vendor: "Vixi AI Goods", type: "Bundle", price: 45, tags: ["gift", "bundle"], col: 1, opts: ["Size", ["Small", "Large"]] },
  { t: "Holiday Bundle", vendor: "Vixi AI Goods", type: "Bundle", price: 79, tags: ["gift", "bundle", "winter"], col: 1, opts: null, status: "DRAFT" },
  { t: "Mystery Box", vendor: "Vixi AI Goods", type: "Bundle", price: 30, tags: ["gift", "bundle", "sale"], col: 2, opts: null, cmp: 50 },
];
const COLLECTIONS = ["Apparel", "Home & Living", "Accessories", "Outdoor"];

function demo(store: MockStore): void {
  const rnd = prng(42);
  const now = store.now();
  const dl = store.put("locations", {
    ...store.primaryLocation()!, id: store.newId("Location"), name: "Downtown Store", isPrimary: false, address: { __typename: "LocationAddress", address1: "88 Court St", city: "Brooklyn", province: "New York", provinceCode: "NY", country: "United States", countryCode: "US", zip: "11201", formatted: ["Downtown Store", "Brooklyn"] },
  });
  const [main] = store.list("locations");
  const when = (daysAgo: number) => iso(now - daysAgo * DAY);

  // collections
  const cols = COLLECTIONS.map((title, i) => store.put("collections", collection(store, title, [], when(300 - i))));
  const sale = store.put("collections", { ...collection(store, "On Sale", [], when(120)), ruleSet: { __typename: "CollectionRuleSet", appliedDisjunctively: false, rules: [{ __typename: "CollectionRule", column: "TAG", relation: "EQUALS", condition: "sale", conditionObject: null }] } });
  void sale;

  // products
  PRODUCTS.forEach((s, i) => {
    const created = when(280 - i * 7);
    const p = createProduct(store, {
      title: s.t, vendor: s.vendor, productType: s.type, tags: s.tags, status: s.status ?? "ACTIVE", at: created,
      descriptionHtml: s.noDesc ? "" : `<p>${s.t} from ${s.vendor}. Made to last.</p>`,
      seo: s.noDesc ? { title: null, description: null } : { title: `${s.t} | Demo Store`, description: `Shop the ${s.t.toLowerCase()}.` },
      imageUrl: s.noImage ? null : `https://cdn.example.com/${slugify(s.t)}.jpg`,
    }, false);
    if (s.opts) p.options = [{ __typename: "ProductOption", id: store.newId("ProductOption"), name: s.opts[0], position: 1, values: [], optionValues: [], declared: [], linkedMetafield: null }];
    else p.options = [{ __typename: "ProductOption", id: store.newId("ProductOption"), name: "Title", position: 1, values: [], optionValues: [], declared: [], linkedMetafield: null }];
    const values = s.opts ? s.opts[1] : ["Default Title"];
    values.forEach((val, vi) => {
      const price = s.price + (vi > 0 && s.opts?.[0] === "Size" ? vi * 2 : 0);
      const total = s.stock === "out" ? 0 : s.stock === "low" ? (vi === 0 ? 2 : vi === 1 ? 4 : 18) : rnd.int(8, 70);
      const main_ = Math.ceil(total * 0.65);
      addVariant(store, p, {
        price, compareAtPrice: s.cmp ?? null, sku: `${slugify(s.t).toUpperCase().slice(0, 6).replace(/-/g, "")}-${(s.opts ? val : "STD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5)}`,
        optionValues: s.opts ? [{ optionName: s.opts[0], name: val }] : undefined, tracked: !s.untracked, cost: Math.round(price * 0.42 * 100) / 100, at: created,
        quantities: [{ locationId: main!.id, quantity: main_ }, { locationId: dl.id, quantity: total - main_ }],
      });
    });
    store.recomputeProduct(p);
    cols[s.col]!.productIds.push(p.id);
  });

  // customers
  const customers: Rec[] = [];
  for (let i = 0; i < 40; i++) {
    const first = FIRST[i % FIRST.length]!, last = LAST[(i * 3 + 1) % LAST.length]!;
    customers.push(createCustomer(store, {
      firstName: first, lastName: last, email: `${first}.${last}${i}@example.com`.toLowerCase(), at: when(rnd.int(10, 260)), marketing: rnd.chance(0.6),
      tags: i % 7 === 0 ? ["vip"] : i % 5 === 0 ? ["wholesale"] : [], address: address({ city: rnd.pick(["Brooklyn", "Austin", "Portland", "Chicago"]), firstName: first, lastName: last, name: `${first} ${last}` }),
    }));
  }

  // orders: ~50 in the last 45 days. Repeat buyers = first 8 customers (3-5 orders), lapsed = customers 8..19 (one early order), singles after.
  const activeVariants = store.list("variants").filter((v) => store.get("products", v.productId)!.status === "ACTIVE" && v.inventoryQuantity > 0);
  const plan: Array<{ cust: number; day: number }> = [];
  for (let c = 0; c < 8; c++) for (let k = 0; k < (c % 3) + 3 && plan.length < 24; k++) plan.push({ cust: c, day: rnd.int(0, 44) });
  for (let c = 8; c < 20; c++) plan.push({ cust: c, day: rnd.int(33, 44) });
  for (let c = 20; plan.length < 50; c++) plan.push({ cust: c % 40, day: rnd.int(0, 30) });
  plan.sort((a, b) => b.day - a.day);
  const orders: Rec[] = [];
  plan.forEach((pl, idx) => {
    const lines = Array.from({ length: rnd.int(1, 3) }, () => {
      const v = rnd.pick(activeVariants);
      return { variantId: v.id, quantity: rnd.int(1, 3) };
    });
    const cust = customers[pl.cust]!;
    const roll = rnd.next();
    const fin = roll < 0.15 ? "pending" : "paid";
    const createdAt = now - pl.day * DAY - rnd.int(0, 20) * 3_600_000;
    const o = store.insertOrder({
      customerId: cust.id, lineItems: lines, shippingPrice: rnd.pick([0, 5, 8.5]), taxRate: 0.08, financial: fin, createdAt,
      fulfilled: fin === "paid" && pl.day > 4 && rnd.chance(0.9), tags: idx % 9 === 0 ? ["gift"] : [], discountTotal: idx % 11 === 0 ? 5 : 0, discountCodes: idx % 11 === 0 ? ["WELCOME10"] : [],
    });
    if (fin === "paid") {
      const r2 = rnd.next();
      if (r2 < 0.08) { // fully refunded
        applyRefund(store, o, { lines: o.lineItems.map((l: Rec) => ({ lineItemId: l.id, quantity: l.quantity, restockType: "RETURN" })), shippingAmount: o.shippingPrice, transactions: [{ amount: num(o.totalReceivedSet.shopMoney.amount) }], note: "Customer changed mind", at: iso(createdAt + 2 * DAY) });
      } else if (r2 < 0.15) { // partial
        const l = o.lineItems[0];
        applyRefund(store, o, { lines: [{ lineItemId: l.id, quantity: 1, restockType: "NO_RESTOCK" }], transactions: [{ amount: Math.round(l.unitPrice * 1.08 * 100) / 100 }], note: "Damaged item", at: iso(createdAt + 3 * DAY) });
      }
    }
    orders.push(o);
  });
  // one cancelled unpaid order
  const pend = orders.find((o) => o.displayFinancialStatus === "PENDING");
  if (pend) { pend.cancelledAt = iso(now - 2 * DAY); pend.cancelReason = "CUSTOMER"; pend.closedAt = pend.cancelledAt; for (const fo of store.list("fulfillmentOrders")) if (fo.orderId === pend.id) fo.status = "CANCELLED"; store.recomputeOrder(pend); }
  for (const l of store.list("locations")) l.hasUnfulfilledOrders = store.list("fulfillmentOrders").some((f) => f.status === "OPEN" && f.assignedLocationId === l.id);

  // discounts
  const mkDisc = (kind: "code" | "automatic", d: Rec) => { Object.assign(d, summarizeDiscount(d, "USD")); createDiscountRecord(store, kind, d); };
  const base = (title: string, startDays: number, endDays: number | null): Rec => ({
    title, startsAt: when(startDays), endsAt: endDays == null ? null : when(endDays), createdAt: when(startDays), updatedAt: when(startDays), asyncUsageCount: 0, tags: [], recurringCycleLimit: 1,
    combinesWith: { __typename: "DiscountCombinesWith", orderDiscounts: false, productDiscounts: false, shippingDiscounts: true }, context: { __typename: "DiscountBuyerSelectionAll", all: "ALL" },
    discountClasses: ["ORDER"], discountClass: "ORDER", minimumRequirement: null, usageLimit: null, appliesOncePerCustomer: false,
    customerGets: { __typename: "DiscountCustomerGets", appliesOnOneTimePurchase: true, appliesOnSubscription: false, items: { __typename: "AllDiscountItems", allItems: true }, value: null },
  });
  const welcome = base("Welcome 10%", 90, null); welcome.__typename = "DiscountCodeBasic"; welcome.codes = [{ __typename: "DiscountRedeemCode", id: store.newId("DiscountRedeemCode"), code: "WELCOME10", asyncUsageCount: 7 }]; welcome.asyncUsageCount = 7;
  welcome.customerGets.value = { __typename: "DiscountPercentage", percentage: 0.1 }; mkDisc("code", welcome);
  const summer = base("Summer sale", 150, 100); summer.__typename = "DiscountCodeBasic"; summer.codes = [{ __typename: "DiscountRedeemCode", id: store.newId("DiscountRedeemCode"), code: "SUMMER20", asyncUsageCount: 31 }]; summer.asyncUsageCount = 31;
  summer.customerGets.value = { __typename: "DiscountPercentage", percentage: 0.2 }; mkDisc("code", summer);
  const auto = base("Spend $100 save $10", 30, null); auto.__typename = "DiscountAutomaticBasic";
  auto.customerGets.value = { __typename: "DiscountAmount", amount: money(10), appliesOnEachItem: false };
  auto.minimumRequirement = { __typename: "DiscountMinimumSubtotal", greaterThanOrEqualToSubtotal: money(100) }; mkDisc("automatic", auto);

  // content
  const pg = (title: string, body: string, d: number) => store.put("pages", { __typename: "Page", id: store.newId("Page"), title, handle: slugify(title), body, bodySummary: body.replace(/<[^>]*>/g, "").slice(0, 150), isPublished: true, publishedAt: when(d), createdAt: when(d), updatedAt: when(d), templateSuffix: null });
  pg("About us", "<p>We make small-batch goods for everyday life.</p>", 200);
  pg("Shipping & Returns", "<p>Free returns within 30 days.</p>", 190);
  const blog = store.list("blogs")[0]!;
  ["Spring collection preview", "How we source our wool", "Care guide: linen"].forEach((title, i) => store.put("articles", {
    __typename: "Article", id: store.newId("Article"), blogId: blog.id, title, handle: slugify(title), body: `<p>${title} - read more on our blog.</p>`, summary: `${title}.`, isPublished: true, publishedAt: when(60 - i * 20), createdAt: when(60 - i * 20),
    updatedAt: when(60 - i * 20), tags: i === 0 ? ["news"] : ["guide"], author: { __typename: "ArticleAuthor", name: "Demo Store Team" }, image: null, templateSuffix: null,
  }));
  const menu = store.list("menus").find((m) => m.handle === "main-menu")!;
  menu.items.push(menuItem(store, "Apparel", "COLLECTION", `/collections/${slugify("Apparel")}`, cols[0]!.id), menuItem(store, "About us", "PAGE", "/pages/about-us"));
  [["/old-tee", "/products/classic-tee"], ["/sale", "/collections/on-sale"], ["/blog", "/blogs/news"]].forEach(([path, target]) => store.put("redirects", { __typename: "UrlRedirect", id: store.newId("UrlRedirect"), path, target }));

  // segments, definitions, markets
  [["Repeat buyers", "number_of_orders >= 3"], ["Lapsed customers", "last_order_date < -30d"], ["New this month", "customer_added_date >= -30d"]].forEach(([name, query]) =>
    store.put("segments", { __typename: "Segment", id: store.newId("Segment"), name, query, creationDate: when(100), lastEditDate: when(100) }));
  store.put("metafieldDefinitions", { __typename: "MetafieldDefinition", id: store.newId("MetafieldDefinition"), name: "Material", namespace: "custom", key: "material", ownerType: "PRODUCT", description: "Primary material", type: { __typename: "MetafieldDefinitionType", name: "single_line_text_field", category: "TEXT" }, pinnedPosition: null, validations: [], useAsCollectionCondition: false, validationStatus: "ALL_VALID" });
  store.put("metafieldDefinitions", { __typename: "MetafieldDefinition", id: store.newId("MetafieldDefinition"), name: "Birthday", namespace: "custom", key: "birthday", ownerType: "CUSTOMER", description: null, type: { __typename: "MetafieldDefinitionType", name: "date", category: "DATE_TIME" }, pinnedPosition: null, validations: [], useAsCollectionCondition: false, validationStatus: "ALL_VALID" });
  store.put("markets", market(store, "Canada", "ca", false, ["CA"], when(150)));
  store.put("giftCards", { __typename: "GiftCard", id: store.newId("GiftCard"), lastCharacters: "A1B2", initialValue: money(50), balance: money(50), enabled: true, expiresOn: null, note: "Demo card", createdAt: when(40), updatedAt: when(40), customerId: customers[0]!.id, code: "demo0000000a1b2" });
  store.translations.push({ resourceId: store.list("products")[0]!.id, locale: "fr", key: "title", value: "T-shirt classique", market: null, updatedAt: when(10) });
}

function collection(store: MockStore, title: string, productIds: string[], at: string): Rec {
  return {
    __typename: "Collection", id: store.newId("Collection"), title, handle: slugify(title), descriptionHtml: `<p>${title}</p>`, description: title, sortOrder: "BEST_SELLING", productIds, ruleSet: null,
    seo: { __typename: "SEO", title: null, description: null }, templateSuffix: null, image: null, updatedAt: at, createdAt: at,
  };
}
export { mediaImage };
