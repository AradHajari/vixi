// Customers, segments, discounts, gift cards.
import { createCustomer, createDiscountRecord, summarizeDiscount } from "../domain.js";
import { M, Q, R, type Ctx } from "../registry.js";
import { money, num, type Rec } from "../util.js";
import { blank, count, has, listRoot, mailing, normTags, numId, payload, setMetafield, ue } from "./util.js";

/* ------------------------------ customers ------------------------------ */

const custAcc = {
  email: (c: Rec) => c.email, first_name: (c: Rec) => c.firstName, last_name: (c: Rec) => c.lastName, tag: (c: Rec) => c.tags, state: (c: Rec) => c.state, phone: (c: Rec) => c.phone,
  created_at: (c: Rec) => c.createdAt, updated_at: (c: Rec) => c.updatedAt, orders_count: (c: Rec) => c.numberOfOrders, total_spent: (c: Rec) => c.amountSpent.amount,
  country: (c: Rec) => c.defaultAddress?.country, city: (c: Rec) => c.defaultAddress?.city, accepts_marketing: (c: Rec) => String(c.emailMarketingConsent?.marketingState === "SUBSCRIBED"),
  name: (c: Rec) => c.displayName,
};
const custText = (c: Rec) => [c.displayName, c.email ?? "", c.phone ?? "", ...c.tags];
const custSorts = {
  CREATED_AT: (c: Rec) => c.createdAt, UPDATED_AT: (c: Rec) => c.updatedAt, NAME: (c: Rec) => (c.displayName ?? "").toLowerCase(), LOCATION: (c: Rec) => c.defaultAddress?.city ?? "",
  RELEVANCE: (c: Rec) => Number(numId(c.id)),
};
Q("customers", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("customers"), custAcc, custText, custSorts), ["read_customers"]);
Q("customer", (_s, a, ctx) => ctx.store.get("customers", a.id) ?? null, ["read_customers"]);
Q("customersCount", (_s, a, ctx, info) => count(listRoot(ctx, info, a, ctx.store.list("customers"), custAcc, custText, {}).length, a), ["read_customers"]);
Q("customerByIdentifier", (_s, a, ctx) => ctx.store.list("customers").find((c) => (a.identifier.id && c.id === a.identifier.id) || (a.identifier.emailAddress && c.email === a.identifier.emailAddress)) ?? null, ["read_customers"]);

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function validateCustomer(ctx: Ctx, inp: Rec, self?: Rec): Rec[] {
  const errs: Rec[] = [];
  const email = has(inp, "email") ? inp.email : self?.email;
  const phone = has(inp, "phone") ? inp.phone : self?.phone;
  const first = has(inp, "firstName") ? inp.firstName : self?.firstName;
  const last = has(inp, "lastName") ? inp.lastName : self?.lastName;
  if (blank(email) && blank(phone) && blank(first) && blank(last)) errs.push(ue(null, "A name, phone number, or email address must be present", "INVALID"));
  if (!blank(inp.email) && !EMAIL.test(inp.email)) errs.push(ue(["email"], "Email is invalid", "INVALID"));
  else if (!blank(inp.email) && ctx.store.list("customers").some((c) => c.id !== self?.id && c.email?.toLowerCase() === String(inp.email).toLowerCase())) errs.push(ue(["email"], "Email has already been taken", "TAKEN"));
  if (!blank(inp.phone) && !/^\+?[0-9 ().-]{7,20}$/.test(inp.phone)) errs.push(ue(["phone"], "Phone is invalid", "INVALID"));
  else if (!blank(inp.phone) && ctx.store.list("customers").some((c) => c.id !== self?.id && c.phone === inp.phone)) errs.push(ue(["phone"], "Phone number has already been taken", "TAKEN"));
  return errs;
}
M("customerCreate", (_s, a, ctx) => {
  const inp = a.input as Rec;
  const errs = validateCustomer(ctx, inp);
  if (errs.length) return payload({ customer: null }, errs);
  const c = createCustomer(ctx.store, { firstName: inp.firstName, lastName: inp.lastName, email: inp.email, phone: inp.phone, tags: normTags(inp.tags), note: inp.note, taxExempt: inp.taxExempt, locale: inp.locale, address: inp.addresses?.[0] ? mailing(inp.addresses[0]) : null, marketing: inp.emailMarketingConsent?.marketingState === "SUBSCRIBED" });
  if (inp.addresses?.length > 1) { c.addresses = inp.addresses.map((x: Rec) => mailing(x)); c.defaultAddress = c.addresses[0]; }
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(ctx.store, c.id, m.namespace ?? "custom", m.key, m.value, m.type);
  return payload({ customer: c });
}, ["write_customers"]);
M("customerUpdate", (_s, a, ctx) => {
  const inp = a.input as Rec;
  const c = ctx.store.get("customers", inp.id);
  if (!c) return payload({ customer: null }, [ue(["id"], "Customer does not exist", "INVALID")]);
  const errs = validateCustomer(ctx, inp, c);
  if (errs.length) return payload({ customer: null }, errs);
  for (const k of ["firstName", "lastName", "email", "phone", "note", "locale"]) if (has(inp, k)) c[k] = inp[k];
  if (has(inp, "tags")) c.tags = normTags(inp.tags);
  if (has(inp, "taxExempt")) c.taxExempt = !!inp.taxExempt;
  if (inp.emailMarketingConsent) c.emailMarketingConsent = { __typename: "CustomerEmailMarketingConsentState", marketingState: inp.emailMarketingConsent.marketingState, marketingOptInLevel: inp.emailMarketingConsent.marketingOptInLevel ?? "SINGLE_OPT_IN", consentUpdatedAt: ctx.store.stamp() };
  if (inp.addresses?.length) { c.addresses = inp.addresses.map((x: Rec) => mailing(x)); c.defaultAddress = c.addresses[0]; }
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(ctx.store, c.id, m.namespace ?? "custom", m.key, m.value, m.type);
  c.updatedAt = ctx.store.stamp();
  ctx.store.recomputeCustomer(c);
  return payload({ customer: c });
}, ["write_customers"]);
M("customerDelete", (_s, a, ctx) => {
  const c = ctx.store.get("customers", a.input.id);
  if (!c) return payload({ deletedCustomerId: null, shop: ctx.store.shop }, [ue(["id"], "Customer can't be found", "INVALID")]);
  if (ctx.store.ordersOf(c.id).length) return payload({ deletedCustomerId: null, shop: ctx.store.shop }, [ue(["id"], "Customer can't be deleted because they have associated orders", "FAILED_TO_DELETE")]);
  ctx.store.remove("customers", c.id);
  return payload({ deletedCustomerId: c.id, shop: ctx.store.shop });
}, ["write_customers"]);

R("Customer.defaultAddress", (c) => c.defaultAddress ?? null);
R("Customer.numberOfOrders", (c) => c.numberOfOrders);
R("Customer.displayName", (c) => c.displayName);

/* ------------------------------ segments ------------------------------ */

const segAcc = { name: (s: Rec) => s.name, id: (s: Rec) => numId(s.id) };
Q("segments", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("segments"), segAcc, (s) => [s.name], { CREATION_DATE: (s) => s.creationDate, LAST_EDIT_DATE: (s) => s.lastEditDate, ID: (s) => Number(numId(s.id)) }, "CREATION_DATE"), ["read_customers"]);
Q("segment", (_s, a, ctx) => ctx.store.get("segments", a.id) ?? null, ["read_customers"]);
Q("segmentsCount", (_s, a, ctx) => count(ctx.store.list("segments").length, a), ["read_customers"]);
const SEG_QUERY = /^\s*[a-z_]+(\s|\.|<|>|=|!|\()/i;
M("segmentCreate", (_s, a, ctx) => {
  const errs: Rec[] = [];
  if (blank(a.name)) errs.push(ue(["name"], "Name can't be blank", "BLANK"));
  if (blank(a.query)) errs.push(ue(["query"], "Query can't be blank", "BLANK"));
  else if (!SEG_QUERY.test(a.query)) errs.push(ue(["query"], `Query is invalid: unexpected token near '${String(a.query).slice(0, 12)}'`, "INVALID"));
  if (!errs.length && ctx.store.list("segments").some((s) => s.name === a.name)) errs.push(ue(["name"], "Name has already been taken", "TAKEN"));
  if (errs.length) return payload({ segment: null }, errs);
  const at = ctx.store.stamp();
  return payload({ segment: ctx.store.put("segments", { __typename: "Segment", id: ctx.store.newId("Segment"), name: a.name, query: a.query, creationDate: at, lastEditDate: at }) });
}, ["write_customers"]);
M("segmentUpdate", (_s, a, ctx) => {
  const s = ctx.store.get("segments", a.id);
  if (!s) return payload({ segment: null }, [ue(["id"], "Segment does not exist", "INVALID")]);
  if (a.name != null && blank(a.name)) return payload({ segment: null }, [ue(["name"], "Name can't be blank", "BLANK")]);
  if (a.name != null) s.name = a.name;
  if (a.query != null) s.query = a.query;
  s.lastEditDate = ctx.store.stamp();
  return payload({ segment: s });
}, ["write_customers"]);
M("segmentDelete", (_s, a, ctx) => {
  if (!ctx.store.get("segments", a.id)) return payload({ deletedSegmentId: null }, [ue(["id"], "Segment does not exist", "INVALID")]);
  ctx.store.remove("segments", a.id);
  return payload({ deletedSegmentId: a.id });
}, ["write_customers"]);

/* ------------------------------ discounts ------------------------------ */

const statusOf = (d: Rec, now: number) => {
  if (d.startsAt && Date.parse(d.startsAt) > now) return "SCHEDULED";
  if (d.endsAt && Date.parse(d.endsAt) <= now) return "EXPIRED";
  return "ACTIVE";
};
const inner = (n: Rec) => n.codeDiscount ?? n.automaticDiscount;
const discAcc = (ctx: Ctx) => ({
  status: (n: Rec) => statusOf(inner(n), ctx.now()), title: (n: Rec) => inner(n).title, code: (n: Rec) => (inner(n).codes ?? []).map((c: Rec) => c.code), type: (n: Rec) => (n.codeDiscount ? "basic" : "basic"),
  method: (n: Rec) => (n.codeDiscount ? "code" : "automatic"), starts_at: (n: Rec) => inner(n).startsAt, ends_at: (n: Rec) => inner(n).endsAt, created_at: (n: Rec) => inner(n).createdAt,
  discount_class: (n: Rec) => inner(n).discountClass,
});
const discSorts = { CREATED_AT: (n: Rec) => inner(n).createdAt, TITLE: (n: Rec) => inner(n).title, UPDATED_AT: (n: Rec) => inner(n).updatedAt, ENDS_AT: (n: Rec) => inner(n).endsAt ?? "", STARTS_AT: (n: Rec) => inner(n).startsAt, RELEVANCE: (n: Rec) => Number(numId(n.id)) };
const discText = (n: Rec) => [inner(n).title, ...(inner(n).codes ?? []).map((c: Rec) => c.code)];
const DISC = ["read_discounts"];
Q("codeDiscountNodes", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("discounts").filter((n) => n.codeDiscount), discAcc(ctx), discText, discSorts), DISC);
Q("automaticDiscountNodes", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("discounts").filter((n) => n.automaticDiscount), discAcc(ctx), discText, discSorts), DISC);
Q("discountNodes", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("discounts"), discAcc(ctx), discText, discSorts), DISC);
Q("discountNodesCount", (_s, a, ctx, info) => count(listRoot(ctx, info, a, ctx.store.list("discounts"), discAcc(ctx), discText, {}).length, a), DISC);
Q("discountNode", (_s, a, ctx) => ctx.store.get("discounts", a.id) ?? null, DISC);
Q("codeDiscountNode", (_s, a, ctx) => { const n = ctx.store.get("discounts", a.id); return n?.codeDiscount ? n : null; }, DISC);
Q("automaticDiscountNode", (_s, a, ctx) => { const n = ctx.store.get("discounts", a.id); return n?.automaticDiscount ? n : null; }, DISC);
Q("codeDiscountNodeByCode", (_s, a, ctx) => ctx.store.list("discounts").find((n) => n.codeDiscount?.codes.some((c: Rec) => c.code.toLowerCase() === String(a.code).toLowerCase())) ?? null, DISC);
for (const t of ["DiscountCodeBasic", "DiscountAutomaticBasic"]) R(`${t}.status`, (d, _a, ctx) => statusOf(d, ctx.now()));
R("DiscountCodeBasic.codesCount", (d) => count(d.codes.length, {}));
R("DiscountProducts.products", (d) => d.products ?? []);
R("DiscountProducts.productVariants", (d) => d.productVariants ?? []);
R("DiscountCollections.collections", (d) => d.collections ?? []);
R("DiscountCustomers.customers", (d) => d.customers ?? []);

function buildDiscount(ctx: Ctx, kind: "code" | "automatic", inp: Rec, existing: Rec | null, root: string): { d?: Rec; errs: Rec[] } {
  const st = ctx.store;
  const errs: Rec[] = [];
  const f = (...p: string[]) => [root, ...p];
  const title = has(inp, "title") ? inp.title : existing?.title;
  if (blank(title)) errs.push(ue(f("title"), "Title can't be blank", "BLANK"));
  const startsAt = inp.startsAt ?? existing?.startsAt ?? st.stamp();
  const endsAt = has(inp, "endsAt") ? inp.endsAt : existing?.endsAt ?? null;
  if (endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) errs.push(ue(f("endsAt"), "Ends at must be after starts at", "END_DATE_BEFORE_START_DATE"));
  if (inp.usageLimit != null && inp.usageLimit < 1) errs.push(ue(f("usageLimit"), "Usage limit must be greater than or equal to 1", "GREATER_THAN_OR_EQUAL_TO"));
  let codes: Rec[] | undefined = existing?.codes;
  if (kind === "code") {
    const code = has(inp, "code") ? inp.code : existing?.codes?.[0]?.code;
    if (blank(code)) errs.push(ue(f("code"), "Code can't be blank", "BLANK"));
    else if (/\s/.test(code)) errs.push(ue(f("code"), "Code cannot contain whitespace", "INVALID"));
    else if (st.list("discounts").some((n) => n.id !== (existing ? existing.__nodeId : "") && n.codeDiscount?.codes.some((c: Rec) => c.code.toLowerCase() === String(code).toLowerCase()) && n.codeDiscount !== existing)) errs.push(ue(f("code"), "Code must be unique. Please try a different code.", "TAKEN"));
    else codes = [{ __typename: "DiscountRedeemCode", id: existing?.codes?.[0]?.id ?? st.newId("DiscountRedeemCode"), code, asyncUsageCount: existing?.codes?.[0]?.asyncUsageCount ?? 0 }];
  }
  // customerGets
  const cg = inp.customerGets;
  let customerGets: Rec | undefined = existing?.customerGets;
  if (cg) {
    const v = cg.value;
    let value: Rec | null = null;
    if (!v) errs.push(ue(f("customerGets", "value"), "Value is required", "BLANK"));
    else if (v.percentage != null) {
      if (!(v.percentage > 0 && v.percentage <= 1)) errs.push(ue(f("customerGets", "value", "percentage"), "Value must be between 0.0 and 1.0", "VALUE_OUTSIDE_RANGE"));
      value = { __typename: "DiscountPercentage", percentage: v.percentage };
    } else if (v.discountAmount) {
      if (!(num(v.discountAmount.amount) > 0)) errs.push(ue(f("customerGets", "value", "discountAmount", "amount"), "Value must be greater than 0", "VALUE_OUTSIDE_RANGE"));
      value = { __typename: "DiscountAmount", amount: money(num(v.discountAmount.amount), st.currency), appliesOnEachItem: !!v.discountAmount.appliesOnEachItem };
    } else if (v.discountOnQuantity) {
      value = { __typename: "DiscountOnQuantity", quantity: { __typename: "DiscountQuantity", quantity: String(v.discountOnQuantity.quantity ?? "1") }, effect: v.discountOnQuantity.effect?.percentage != null ? { __typename: "DiscountPercentage", percentage: v.discountOnQuantity.effect.percentage } : { __typename: "DiscountAmount", amount: money(num(v.discountOnQuantity.effect?.amount), st.currency), appliesOnEachItem: false } };
    }
    let items: Rec = existing?.customerGets?.items ?? { __typename: "AllDiscountItems", allItems: true };
    if (cg.items) {
      if (cg.items.products) {
        const prods = (cg.items.products.productsToAdd ?? []).map((id: string) => st.get("products", id));
        const vars = (cg.items.products.productVariantsToAdd ?? []).map((id: string) => st.get("variants", id));
        if (prods.includes(undefined) || vars.includes(undefined)) errs.push(ue(f("customerGets", "items", "products"), "Product does not exist", "INVALID"));
        items = { __typename: "DiscountProducts", products: prods.filter(Boolean), productVariants: vars.filter(Boolean) };
      } else if (cg.items.collections) {
        const cols = (cg.items.collections.add ?? []).map((id: string) => st.get("collections", id));
        if (cols.includes(undefined)) errs.push(ue(f("customerGets", "items", "collections"), "Collection does not exist", "INVALID"));
        items = { __typename: "DiscountCollections", collections: cols.filter(Boolean) };
      } else items = { __typename: "AllDiscountItems", allItems: true };
    }
    customerGets = { __typename: "DiscountCustomerGets", value: value ?? existing?.customerGets?.value ?? null, items, appliesOnOneTimePurchase: cg.appliesOnOneTimePurchase ?? true, appliesOnSubscription: cg.appliesOnSubscription ?? false };
  } else if (!customerGets) errs.push(ue(f("customerGets"), "Customer gets is required", "BLANK"));
  let minimumRequirement = existing?.minimumRequirement ?? null;
  if (inp.minimumRequirement) {
    const mr = inp.minimumRequirement;
    if (mr.subtotal) {
      if (!(num(mr.subtotal.greaterThanOrEqualToSubtotal) > 0)) errs.push(ue(f("minimumRequirement", "subtotal", "greaterThanOrEqualToSubtotal"), "Minimum subtotal must be greater than 0", "GREATER_THAN"));
      minimumRequirement = { __typename: "DiscountMinimumSubtotal", greaterThanOrEqualToSubtotal: money(num(mr.subtotal.greaterThanOrEqualToSubtotal), st.currency) };
    } else if (mr.quantity) minimumRequirement = { __typename: "DiscountMinimumQuantity", greaterThanOrEqualToQuantity: String(mr.quantity.greaterThanOrEqualToQuantity ?? "1") };
  }
  let context = existing?.context ?? { __typename: "DiscountBuyerSelectionAll", all: "ALL" };
  const ctxIn = inp.context ?? (inp.customerSelection ? { all: inp.customerSelection.all ? "ALL" : undefined, customers: inp.customerSelection.customers } : null);
  if (ctxIn?.customers) context = { __typename: "DiscountCustomers", customers: (ctxIn.customers.add ?? []).map((id: string) => st.get("customers", id)).filter(Boolean) };
  else if (ctxIn?.customerSegments) context = { __typename: "DiscountCustomerSegments", segments: (ctxIn.customerSegments.add ?? []).map((id: string) => st.get("segments", id)).filter(Boolean) };
  else if (ctxIn?.all) context = { __typename: "DiscountBuyerSelectionAll", all: "ALL" };
  if (errs.length) return { errs };
  const at = st.stamp();
  const cw = inp.combinesWith ?? existing?.combinesWith ?? {};
  const d: Rec = {
    __typename: kind === "code" ? "DiscountCodeBasic" : "DiscountAutomaticBasic", title, startsAt, endsAt, createdAt: existing?.createdAt ?? at, updatedAt: at, asyncUsageCount: existing?.asyncUsageCount ?? 0,
    usageLimit: has(inp, "usageLimit") ? inp.usageLimit : existing?.usageLimit ?? null, appliesOncePerCustomer: has(inp, "appliesOncePerCustomer") ? !!inp.appliesOncePerCustomer : existing?.appliesOncePerCustomer ?? false,
    tags: has(inp, "tags") ? normTags(inp.tags) : existing?.tags ?? [], recurringCycleLimit: inp.recurringCycleLimit ?? existing?.recurringCycleLimit ?? 1,
    combinesWith: { __typename: "DiscountCombinesWith", orderDiscounts: !!cw.orderDiscounts, productDiscounts: !!cw.productDiscounts, shippingDiscounts: !!cw.shippingDiscounts },
    context, customerGets, minimumRequirement, discountClasses: [customerGets!.items.__typename === "AllDiscountItems" ? "ORDER" : "PRODUCT"], discountClass: customerGets!.items.__typename === "AllDiscountItems" ? "ORDER" : "PRODUCT",
    ...(kind === "code" ? { codes } : {}),
  };
  Object.assign(d, summarizeDiscount(d, st.currency));
  return { d, errs };
}

M("discountCodeBasicCreate", (_s, a, ctx) => {
  const r = buildDiscount(ctx, "code", a.basicCodeDiscount, null, "basicCodeDiscount");
  if (!r.d) return payload({ codeDiscountNode: null }, r.errs);
  return payload({ codeDiscountNode: createDiscountRecord(ctx.store, "code", r.d) });
}, ["write_discounts"]);
M("discountCodeBasicUpdate", (_s, a, ctx) => {
  const n = ctx.store.get("discounts", a.id);
  if (!n?.codeDiscount) return payload({ codeDiscountNode: null }, [ue(["id"], "Discount does not exist", "INVALID")]);
  n.codeDiscount.__nodeId = n.id;
  const r = buildDiscount(ctx, "code", a.basicCodeDiscount, n.codeDiscount, "basicCodeDiscount");
  delete n.codeDiscount.__nodeId;
  if (!r.d) return payload({ codeDiscountNode: null }, r.errs);
  n.codeDiscount = r.d; n.discount = r.d;
  return payload({ codeDiscountNode: n });
}, ["write_discounts"]);
M("discountCodeDelete", (_s, a, ctx) => {
  const n = ctx.store.get("discounts", a.id);
  if (!n?.codeDiscount) return payload({ deletedCodeDiscountId: null }, [ue(["id"], "Discount does not exist", "INVALID")]);
  ctx.store.remove("discounts", a.id);
  return payload({ deletedCodeDiscountId: a.id });
}, ["write_discounts"]);
M("discountAutomaticBasicCreate", (_s, a, ctx) => {
  const r = buildDiscount(ctx, "automatic", a.automaticBasicDiscount, null, "automaticBasicDiscount");
  if (!r.d) return payload({ automaticDiscountNode: null }, r.errs);
  return payload({ automaticDiscountNode: createDiscountRecord(ctx.store, "automatic", r.d) });
}, ["write_discounts"]);
M("discountAutomaticBasicUpdate", (_s, a, ctx) => {
  const n = ctx.store.get("discounts", a.id);
  if (!n?.automaticDiscount) return payload({ automaticDiscountNode: null }, [ue(["id"], "Discount does not exist", "INVALID")]);
  const r = buildDiscount(ctx, "automatic", a.automaticBasicDiscount, n.automaticDiscount, "automaticBasicDiscount");
  if (!r.d) return payload({ automaticDiscountNode: null }, r.errs);
  n.automaticDiscount = r.d; n.discount = r.d;
  return payload({ automaticDiscountNode: n });
}, ["write_discounts"]);
M("discountAutomaticDelete", (_s, a, ctx) => {
  const n = ctx.store.get("discounts", a.id);
  if (!n?.automaticDiscount) return payload({ deletedAutomaticDiscountId: null }, [ue(["id"], "Discount does not exist", "INVALID")]);
  ctx.store.remove("discounts", a.id);
  return payload({ deletedAutomaticDiscountId: a.id });
}, ["write_discounts"]);
function toggle(on: boolean, kind: "code" | "automatic") {
  return (_s: unknown, a: Rec, ctx: Ctx) => {
    const n = ctx.store.get("discounts", a.id);
    const d = kind === "code" ? n?.codeDiscount : n?.automaticDiscount;
    const key = kind === "code" ? "codeDiscountNode" : "automaticDiscountNode";
    if (!d) return payload({ [key]: null }, [ue(["id"], "Discount does not exist", "INVALID")]);
    if (on) { d.endsAt = null; if (Date.parse(d.startsAt) > ctx.now()) d.startsAt = ctx.store.stamp(); } else d.endsAt = ctx.store.stamp();
    d.updatedAt = ctx.store.stamp();
    return payload({ [key]: n });
  };
}
M("discountCodeActivate", toggle(true, "code"), ["write_discounts"]);
M("discountCodeDeactivate", toggle(false, "code"), ["write_discounts"]);
M("discountAutomaticActivate", toggle(true, "automatic"), ["write_discounts"]);
M("discountAutomaticDeactivate", toggle(false, "automatic"), ["write_discounts"]);

/* ------------------------------ gift cards ------------------------------ */

Q("giftCards", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("giftCards"), { status: (g: Rec) => (g.enabled ? "enabled" : "disabled"), created_at: (g: Rec) => g.createdAt, balance_status: (g: Rec) => (num(g.balance.amount) > 0 ? "full" : "empty"), customer_id: (g: Rec) => g.customerId?.split("/").pop() }, (g) => [g.lastCharacters, g.note ?? ""], { CREATED_AT: (g) => g.createdAt, BALANCE: (g) => num(g.balance.amount) }), ["read_gift_cards"]);
Q("giftCard", (_s, a, ctx) => ctx.store.get("giftCards", a.id) ?? null, ["read_gift_cards"]);
Q("giftCardsCount", (_s, a, ctx) => count(ctx.store.list("giftCards").length, a), ["read_gift_cards"]);
R("GiftCard.customer", (g, _a, ctx) => ctx.store.get("customers", g.customerId) ?? null);
R("GiftCard.maskedCode", (g) => `•••• •••• •••• ${g.lastCharacters}`);
M("giftCardCreate", (_s, a, ctx) => {
  const inp = a.input as Rec;
  const errs: Rec[] = [];
  if (!(num(inp.initialValue) > 0)) errs.push(ue(["input", "initialValue"], "Initial value must be greater than 0", "GREATER_THAN"));
  if (inp.code != null && (String(inp.code).length < 8 || /[^a-z0-9]/i.test(inp.code))) errs.push(ue(["input", "code"], String(inp.code).length < 8 ? "Code is too short (minimum is 8 characters)" : "Code contains invalid characters", "TOO_SHORT"));
  if (inp.code && ctx.store.list("giftCards").some((g) => g.code === String(inp.code).toLowerCase())) errs.push(ue(["input", "code"], "Code has already been taken", "TAKEN"));
  if (inp.customerId && !ctx.store.get("customers", inp.customerId)) errs.push(ue(["input", "customerId"], "Customer does not exist", "CUSTOMER_NOT_FOUND"));
  if (errs.length) return payload({ giftCard: null, giftCardCode: null }, errs);
  const code = String(inp.code ?? `mock${ctx.store.nextNum()}${"0".repeat(8)}`.slice(0, 16)).toLowerCase();
  const at = ctx.store.stamp();
  const g = ctx.store.put("giftCards", { __typename: "GiftCard", id: ctx.store.newId("GiftCard"), code, lastCharacters: code.slice(-4), initialValue: money(num(inp.initialValue), ctx.store.currency), balance: money(num(inp.initialValue), ctx.store.currency), enabled: true, expiresOn: inp.expiresOn ?? null, note: inp.note ?? null, customerId: inp.customerId ?? null, createdAt: at, updatedAt: at, deactivatedAt: null });
  return payload({ giftCard: g, giftCardCode: code });
}, ["write_gift_cards"]);
M("giftCardDeactivate", (_s, a, ctx) => {
  const g = ctx.store.get("giftCards", a.id);
  if (!g) return payload({ giftCard: null }, [ue(["id"], "Gift card does not exist", "GIFT_CARD_NOT_FOUND")]);
  if (!g.enabled) return payload({ giftCard: g }, [ue(["id"], "Gift card is already deactivated", "GIFT_CARD_NOT_FOUND")]);
  g.enabled = false; g.deactivatedAt = ctx.store.stamp(); g.updatedAt = g.deactivatedAt;
  return payload({ giftCard: g });
}, ["write_gift_cards"]);
