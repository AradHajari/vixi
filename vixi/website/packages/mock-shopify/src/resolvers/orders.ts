// Orders, refunds, transactions, draft orders, fulfillment orders and fulfillments.
import { applyRefund, suggestRefund } from "../refund.js";
import { M, Q, R, type Ctx } from "../registry.js";
import { moneyBag, num, round2, type Rec } from "../util.js";
import { blank, count, has, listRoot, mailing, normTags, numId, payload, setMetafield, ue } from "./util.js";

const FO_READ = ["read_merchant_managed_fulfillment_orders", "read_assigned_fulfillment_orders", "read_third_party_fulfillment_orders", "write_fulfillments"];
const FO_WRITE = ["write_merchant_managed_fulfillment_orders", "write_assigned_fulfillment_orders", "write_third_party_fulfillment_orders", "write_fulfillments"];

const fulfillmentWords = (o: Rec): string[] => (o.displayFulfillmentStatus === "FULFILLED" ? ["fulfilled", "shipped"] : o.displayFulfillmentStatus === "PARTIALLY_FULFILLED" ? ["partial"] : ["unfulfilled", "unshipped"]);
const orderAcc = (ctx: Ctx) => ({
  name: (o: Rec) => o.name, status: (o: Rec) => (o.cancelledAt ? "cancelled" : o.closedAt ? "closed" : "open"), financial_status: (o: Rec) => o.displayFinancialStatus,
  fulfillment_status: (o: Rec) => fulfillmentWords(o), created_at: (o: Rec) => o.createdAt, processed_at: (o: Rec) => o.processedAt, updated_at: (o: Rec) => o.updatedAt,
  tag: (o: Rec) => o.tags, email: (o: Rec) => o.email, customer_id: (o: Rec) => o.customerId?.split("/").pop(), sku: (o: Rec) => o.lineItems.map((l: Rec) => l.sku),
  total_price: (o: Rec) => o.totalPriceSet.shopMoney.amount, cancelled_at: (o: Rec) => o.cancelledAt, test: (o: Rec) => String(!!o.test), source_name: (o: Rec) => o.sourceName,
  discount_code: (o: Rec) => o.discountCodes, location_id: () => ctx.store.primaryLocation()?.id.split("/").pop(), order_number: (o: Rec) => o.number,
});
const orderSorts = {
  CREATED_AT: (o: Rec) => o.createdAt, PROCESSED_AT: (o: Rec) => o.processedAt, UPDATED_AT: (o: Rec) => o.updatedAt, ORDER_NUMBER: (o: Rec) => o.number,
  TOTAL_PRICE: (o: Rec) => num(o.totalPriceSet.shopMoney.amount), CURRENT_TOTAL_PRICE: (o: Rec) => num(o.currentTotalPriceSet.shopMoney.amount), FINANCIAL_STATUS: (o: Rec) => o.displayFinancialStatus,
  FULFILLMENT_STATUS: (o: Rec) => o.displayFulfillmentStatus, TOTAL_ITEMS_QUANTITY: (o: Rec) => o.subtotalLineItemsQuantity, RELEVANCE: (o: Rec) => o.number,
};
const orderText = (o: Rec) => [o.name, o.email ?? "", ...o.lineItems.map((l: Rec) => l.title), o.shippingAddress?.name ?? ""];

Q("orders", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("orders"), orderAcc(ctx), orderText, orderSorts, "PROCESSED_AT"), ["read_orders"]);
Q("order", (_s, a, ctx) => ctx.store.get("orders", a.id) ?? null, ["read_orders"]);
Q("ordersCount", (_s, a, ctx, info) => count(listRoot(ctx, info, a, ctx.store.list("orders"), orderAcc(ctx), orderText, {}).length, a), ["read_orders"]);
Q("refund", (_s, a, ctx) => ctx.store.get("refunds", a.id) ?? null, ["read_orders"]);

const draftAcc = {
  status: (d: Rec) => d.status, email: (d: Rec) => d.email, tag: (d: Rec) => d.tags, created_at: (d: Rec) => d.createdAt, updated_at: (d: Rec) => d.updatedAt, customer_id: (d: Rec) => d.customerId?.split("/").pop(),
};
Q("draftOrders", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("draftOrders"), draftAcc, (d) => [d.name, d.email ?? ""], { UPDATED_AT: (d) => d.updatedAt, NUMBER: (d) => d.number }), ["read_draft_orders"]);
Q("draftOrder", (_s, a, ctx) => ctx.store.get("draftOrders", a.id) ?? null, ["read_draft_orders"]);
Q("draftOrdersCount", (_s, a, ctx, info) => count(listRoot(ctx, info, a, ctx.store.list("draftOrders"), draftAcc, (d) => [d.name], {}).length, a), ["read_draft_orders"]);

const foAcc = (ctx: Ctx) => ({
  status: (f: Rec) => f.status, assigned_location_id: (f: Rec) => f.assignedLocationId.split("/").pop(), order_id: (f: Rec) => f.orderId.split("/").pop(),
  created_at: (f: Rec) => f.createdAt, updated_at: (f: Rec) => f.updatedAt, request_status: (f: Rec) => f.requestStatus, _: () => ctx,
});
Q("fulfillmentOrders", (_s, a, ctx, info) => listRoot(ctx, info, a, ctx.store.list("fulfillmentOrders").filter((f) => a.includeClosed || (f.status !== "CLOSED" && f.status !== "CANCELLED")), foAcc(ctx), (f) => [f.id], {}), FO_READ);
Q("fulfillmentOrder", (_s, a, ctx) => ctx.store.get("fulfillmentOrders", a.id) ?? null, FO_READ);
Q("assignedFulfillmentOrders", (_s, _a, ctx) => ctx.store.list("fulfillmentOrders").filter((f) => f.status === "OPEN"), ["read_assigned_fulfillment_orders"]);

/* ------------------------------ type fields ------------------------------ */

R("Order.customer", (o, _a, ctx) => ctx.store.get("customers", o.customerId) ?? null);
R("Order.fulfillmentOrders", (o, _a, ctx) => ctx.store.list("fulfillmentOrders").filter((f) => f.orderId === o.id));
R("Order.transactions", (o, a) => (a.first != null ? o.transactions.slice(0, a.first) : o.transactions));
R("Order.fulfillments", (o, a) => (a.first != null ? o.fulfillments.slice(0, a.first) : o.fulfillments));
R("Order.refunds", (o) => o.refunds ?? []);
R("Order.discountCode", (o) => o.discountCodes?.[0] ?? null);
R("Order.suggestedRefund", (o, a) => {
  const lines = (a.refundLineItems ?? []).map((l: Rec) => ({ lineItemId: l.lineItemId, quantity: l.quantity, restockType: l.restockType }));
  const shipAmt = a.suggestFullRefund ? num(o.totalShippingPriceSet.shopMoney.amount) : num(a.shippingAmount);
  const full = a.suggestFullRefund ? o.lineItems.map((l: Rec) => ({ lineItemId: l.id, quantity: l.currentQuantity, restockType: "NO_RESTOCK" })) : lines;
  const s = suggestRefund(o, full, a.refundShipping || a.suggestFullRefund ? shipAmt : 0);
  const cur = o.currencyCode;
  const net = num(o.netPaymentSet.shopMoney.amount);
  return {
    __typename: "SuggestedRefund", amountSet: moneyBag(s.total, cur), subtotalSet: moneyBag(s.subtotal, cur), totalTaxSet: moneyBag(s.tax, cur), totalCartDiscountAmountSet: moneyBag(0, cur),
    maximumRefundableSet: moneyBag(net, cur), discountedSubtotalSet: moneyBag(s.subtotal, cur), shipping: { __typename: "ShippingRefund", amountSet: moneyBag(s.shipping, cur), maximumRefundableSet: moneyBag(num(o.totalShippingPriceSet.shopMoney.amount), cur), taxSet: moneyBag(0, cur) },
    refundLineItems: s.detail.map((d) => ({ __typename: "RefundLineItem", id: `gid://shopify/RefundLineItem/0`, quantity: d.line.quantity, lineItemId: d.line.lineItemId, restockType: d.line.restockType ?? "NO_RESTOCK", subtotalSet: moneyBag(d.subtotal, cur), totalTaxSet: moneyBag(d.tax, cur), priceSet: moneyBag(d.subtotal / Math.max(1, d.line.quantity), cur) })),
    suggestedTransactions: [], suggestedOrderTransactions: [],
  };
});
R("Order.totalPrice", (o) => o.totalPriceSet.shopMoney.amount);
R("LineItem.variant", (l, _a, ctx) => ctx.store.get("variants", l.variantId) ?? null);
R("LineItem.product", (l, _a, ctx) => ctx.store.get("products", l.productId) ?? null);
R("LineItem.image", () => null);
R("OrderTransaction.amountSet", (t) => moneyBag(t.amount, t.currencyCode));
R("OrderTransaction.parentTransaction", (t, _a, ctx) => { for (const o of ctx.store.list("orders")) { const p = o.transactions.find((x: Rec) => x.id === t.parentId); if (p) return p; } return null; });
R("OrderTransaction.order", (t, _a, ctx) => ctx.store.list("orders").find((o) => o.transactions.some((x: Rec) => x.id === t.id)) ?? null);
R("OrderTransaction.formattedGateway", (t) => t.gateway);
R("OrderTransaction.paymentDetails", () => null);
R("Refund.order", (r, _a, ctx) => ctx.store.get("orders", r.orderId));
R("Refund.transactions", (r, _a, ctx) => ctx.store.get("orders", r.orderId)?.transactions.filter((t: Rec) => r.transactionIds.includes(t.id)) ?? []);
R("RefundLineItem.lineItem", (rl, _a, ctx) => ctx.store.findLineItem(rl.lineItemId)?.item ?? null);
R("Fulfillment.order", (f, _a, ctx) => ctx.store.get("orders", f.orderId));
R("FulfillmentLineItem.lineItem", (fl, _a, ctx) => ctx.store.findLineItem(fl.lineItemId)?.item ?? null);
R("FulfillmentOrder.order", (f, _a, ctx) => ctx.store.get("orders", f.orderId));
R("FulfillmentOrder.assignedLocation", (f, _a, ctx) => { const l = ctx.store.get("locations", f.assignedLocationId); return { __typename: "FulfillmentOrderAssignedLocation", name: l?.name ?? "", address1: l?.address?.address1 ?? null, city: l?.address?.city ?? null, countryCode: "US", location: l ?? null }; });
R("FulfillmentOrder.fulfillments", (f, _a, ctx) => ctx.store.get("orders", f.orderId)?.fulfillments.filter((x: Rec) => f.fulfillmentIds.includes(x.id)) ?? []);
R("FulfillmentOrder.destination", (f, _a, ctx) => { const a = ctx.store.get("orders", f.orderId)?.shippingAddress; return a ? { __typename: "FulfillmentOrderDestination", id: `${f.id}/dest`, ...a } : null; });
R("FulfillmentOrder.supportedActions", (f) => (f.status === "OPEN" || f.status === "IN_PROGRESS" ? [{ __typename: "FulfillmentOrderSupportedAction", action: "CREATE_FULFILLMENT", externalUrl: null }] : []));
R("FulfillmentOrderLineItem.lineItem", (fl, _a, ctx) => ctx.store.findLineItem(fl.lineItemId)?.item ?? null);
R("FulfillmentOrderLineItem.totalQuantity", (fl) => fl.totalQuantity);
R("Customer.orders", (c, _a, ctx) => ctx.store.ordersOf(c.id));
R("Customer.lastOrder", (c, _a, ctx) => ctx.store.get("orders", c.lastOrderId) ?? null);
R("DraftOrder.customer", (d, _a, ctx) => ctx.store.get("customers", d.customerId) ?? null);
R("DraftOrder.order", (d, _a, ctx) => ctx.store.get("orders", d.orderId) ?? null);
R("DraftOrderLineItem.variant", (l, _a, ctx) => ctx.store.get("variants", l.variantId) ?? null);
R("DraftOrderLineItem.product", (l, _a, ctx) => ctx.store.get("products", l.productId) ?? null);

/* ------------------------------ order mutations ------------------------------ */

const needOrder = (ctx: Ctx, id: string, field: Array<string | number> = ["id"]) => {
  const o = ctx.store.get("orders", id);
  return o ? { o } : { err: ue(field, "Order does not exist", "ORDER_NOT_FOUND") };
};

M("orderUpdate", (_s, a, ctx) => {
  const inp = a.input as Rec;
  const r = needOrder(ctx, inp.id);
  if (!r.o) return payload({ order: null }, [r.err!]);
  const o = r.o;
  if (inp.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(inp.email)) return payload({ order: null }, [ue(["email"], "Email is invalid", "INVALID")]);
  if (has(inp, "email")) o.email = inp.email;
  if (has(inp, "phone")) o.phone = inp.phone;
  if (has(inp, "note")) o.note = inp.note;
  if (has(inp, "tags")) o.tags = normTags(inp.tags);
  if (has(inp, "poNumber")) o.poNumber = inp.poNumber;
  if (inp.shippingAddress) o.shippingAddress = mailing({ ...(o.shippingAddress ?? {}), ...inp.shippingAddress });
  if (inp.customAttributes) o.customAttributes = inp.customAttributes.map((x: Rec) => ({ __typename: "Attribute", key: x.key, value: x.value }));
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(ctx.store, o.id, m.namespace ?? "custom", m.key, m.value, m.type);
  o.updatedAt = ctx.store.stamp();
  return payload({ order: o });
}, ["write_orders"]);

M("orderClose", (_s, a, ctx) => {
  const r = needOrder(ctx, a.input.id);
  if (!r.o) return payload({ order: null }, [r.err!]);
  if (!r.o.closedAt) r.o.closedAt = ctx.store.stamp();
  ctx.store.recomputeOrder(r.o);
  return payload({ order: r.o });
}, ["write_orders"]);
M("orderOpen", (_s, a, ctx) => {
  const r = needOrder(ctx, a.input.id);
  if (!r.o) return payload({ order: null }, [r.err!]);
  r.o.closedAt = null;
  ctx.store.recomputeOrder(r.o);
  return payload({ order: r.o });
}, ["write_orders"]);

M("orderCancel", (_s, a, ctx) => {
  const st = ctx.store;
  const r = needOrder(ctx, a.orderId, ["orderId"]);
  const fail = (e: Rec) => ({ job: null, orderCancelUserErrors: [{ ...e, code: e.code ?? "INVALID" }], userErrors: [e] });
  if (!r.o) return fail(r.err!);
  const o = r.o;
  if (o.cancelledAt) return fail(ue(["orderId"], "Cannot cancel an order that has already been cancelled.", "INVALID"));
  const at = st.stamp();
  const wantRefund = a.refund === true || !!a.refundMethod;
  const received = num(o.totalReceivedSet.shopMoney.amount), refunded = num(o.totalRefundedSet.shopMoney.amount);
  const remaining = o.lineItems.filter((l: Rec) => l.currentQuantity > 0);
  if (a.restock) for (const l of remaining) st.consumeCommitted(l.variantId, Math.max(0, l.currentQuantity - l.fulfilledQuantity));
  if (wantRefund && received - refunded > 0.004 || (wantRefund && remaining.length)) {
    applyRefund(st, o, {
      lines: remaining.map((l: Rec) => ({ lineItemId: l.id, quantity: l.currentQuantity, restockType: a.restock ? "CANCEL" : "NO_RESTOCK" })),
      shippingAmount: 0, transactions: received - refunded > 0.004 ? [{ amount: round2(received - refunded) }] : [], note: a.staffNote ?? "Order cancelled", at,
    });
  } else if (a.restock) {
    for (const l of remaining) st.restock(l.variantId, Math.max(0, l.currentQuantity - l.fulfilledQuantity));
  }
  o.cancelledAt = at; o.cancelReason = a.reason; o.closedAt = at;
  if (a.staffNote) o.note = [o.note, a.staffNote].filter(Boolean).join("\n");
  for (const fo of st.list("fulfillmentOrders")) if (fo.orderId === o.id && fo.status !== "CLOSED") { fo.status = "CANCELLED"; fo.updatedAt = at; }
  st.recomputeOrder(o);
  return { job: { __typename: "Job", id: st.newId("Job"), done: true }, orderCancelUserErrors: [], userErrors: [] };
}, ["write_orders"]);

M("orderMarkAsPaid", (_s, a, ctx) => {
  const r = needOrder(ctx, a.input.id);
  if (!r.o) return payload({ order: null }, [r.err!]);
  const o = r.o;
  const outstanding = num(o.totalOutstandingSet.shopMoney.amount);
  if (o.displayFinancialStatus === "PAID" || outstanding <= 0) return payload({ order: o }, [ue(["id"], "Order cannot be marked as paid.", "ORDER_CANNOT_BE_MARKED_AS_PAID")]);
  if (o.cancelledAt) return payload({ order: o }, [ue(["id"], "Order cannot be marked as paid.", "ORDER_CANNOT_BE_MARKED_AS_PAID")]);
  const at = ctx.store.stamp();
  o.transactions.push({ __typename: "OrderTransaction", id: ctx.store.newId("OrderTransaction"), kind: "SALE", status: "SUCCESS", gateway: "manual", amount: outstanding, currencyCode: o.currencyCode, processedAt: at, createdAt: at, parentId: null, test: o.test, errorCode: null });
  ctx.store.recomputeOrder(o);
  return payload({ order: o });
}, ["write_orders"]);

M("orderCapture", (_s, a, ctx) => {
  const inp = a.input as Rec;
  const r = needOrder(ctx, inp.id, ["input", "id"]);
  if (!r.o) return payload({ transaction: null, order: null }, [r.err!]);
  const o = r.o;
  const parent = o.transactions.find((t: Rec) => t.id === inp.parentTransactionId && t.kind === "AUTHORIZATION" && t.status === "SUCCESS");
  if (!parent) return payload({ transaction: null, order: o }, [ue(["input", "parentTransactionId"], "Transaction does not exist", "INVALID")]);
  const captured = o.transactions.filter((t: Rec) => t.kind === "CAPTURE" && t.parentId === parent.id && t.status === "SUCCESS").reduce((s: number, t: Rec) => s + t.amount, 0);
  const left = round2(parent.amount - captured);
  const amt = num(inp.amount);
  if (!(amt > 0)) return payload({ transaction: null, order: o }, [ue(["input", "amount"], "Amount must be greater than 0", "INVALID")]);
  if (amt > left + 0.004) return payload({ transaction: null, order: o }, [ue(["input", "amount"], `Amount must be less than or equal to the capturable amount (${left.toFixed(2)})`, "INVALID")]);
  const at = ctx.store.stamp();
  const tx = { __typename: "OrderTransaction", id: ctx.store.newId("OrderTransaction"), kind: "CAPTURE", status: "SUCCESS", gateway: parent.gateway, amount: round2(amt), currencyCode: o.currencyCode, processedAt: at, createdAt: at, parentId: parent.id, test: o.test, errorCode: null };
  o.transactions.push(tx);
  ctx.store.recomputeOrder(o);
  return payload({ transaction: tx, order: o });
}, ["write_orders"]);

M("refundCreate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.input as Rec;
  const r = needOrder(ctx, inp.orderId, ["orderId"]);
  if (!r.o) return payload({ refund: null, order: null }, [r.err!]);
  const o = r.o;
  const errs: Rec[] = [];
  const lines: Array<{ lineItemId: string; quantity: number; restockType?: string; locationId?: string }> = [];
  (inp.refundLineItems ?? []).forEach((l: Rec, i: number) => {
    const li = o.lineItems.find((x: Rec) => x.id === l.lineItemId);
    if (!li) { errs.push(ue(["refundLineItems", i, "lineItemId"], "Line item does not exist", "INVALID")); return; }
    if (l.quantity <= 0) { errs.push(ue(["refundLineItems", i, "quantity"], "Quantity must be greater than 0", "INVALID")); return; }
    if (l.quantity > li.currentQuantity) { errs.push(ue(["refundLineItems", i, "quantity"], "Quantity cannot refund more items than were purchased", "INVALID")); return; }
    if ((l.restockType === "RETURN" || l.restockType === "CANCEL") && li.variantId && !l.locationId && l.restockType === "RETURN") errs.push(ue(["refundLineItems", i, "locationId"], "Location is required when restock type is RETURN", "INVALID"));
    lines.push({ lineItemId: l.lineItemId, quantity: l.quantity, restockType: l.restockType ?? "NO_RESTOCK", locationId: l.locationId });
  });
  const received = num(o.totalReceivedSet.shopMoney.amount), refunded = num(o.totalRefundedSet.shopMoney.amount);
  const txTotal = round2((inp.transactions ?? []).reduce((s: number, t: Rec) => s + num(t.amount), 0));
  (inp.transactions ?? []).forEach((t: Rec, i: number) => { if (!(num(t.amount) > 0)) errs.push(ue(["transactions", i, "amount"], "Amount must be greater than 0", "INVALID")); });
  if (!errs.length && txTotal > round2(received - refunded) + 0.004 && !inp.allowOverRefunding) errs.push(ue(["transactions"], `Refund amount $${txTotal.toFixed(2)} is greater than net payment received $${round2(received - refunded).toFixed(2)}`, "INVALID"));
  if (!errs.length && !lines.length && !(inp.transactions ?? []).length && !num(inp.shipping?.amount) && !inp.shipping?.fullRefund) errs.push(ue(["refundLineItems"], "Refund must include at least one line item, shipping, or transaction", "INVALID"));
  if (errs.length) return payload({ refund: null, order: o }, errs);
  const shipRemaining = Math.max(0, num(o.totalShippingPriceSet.shopMoney.amount) - (o.refunds ?? []).reduce((s: number, x: Rec) => s + (x.shippingAmount ?? 0), 0));
  const shippingAmount = inp.shipping?.fullRefund ? shipRemaining : num(inp.shipping?.amount);
  const refund = applyRefund(st, o, {
    lines, shippingAmount, note: inp.note ?? null, at: inp.processedAt ?? undefined,
    transactions: (inp.transactions ?? []).map((t: Rec) => ({ amount: num(t.amount), parentId: t.parentId, gateway: t.gateway })),
  });
  return payload({ refund, order: o });
}, ["write_orders"]);

/* ------------------------------ draft orders ------------------------------ */

function buildDraftLines(ctx: Ctx, items: Rec[], errs: Rec[]): Rec[] {
  const st = ctx.store;
  const out: Rec[] = [];
  items.forEach((li, i) => {
    const v = li.variantId ? st.get("variants", li.variantId) : undefined;
    if (li.variantId && !v) { errs.push(ue(["lineItems", i, "variantId"], "Product variant not found", "INVALID")); return; }
    if (!(li.quantity >= 1)) { errs.push(ue(["lineItems", i, "quantity"], "Quantity must be greater than or equal to 1", "INVALID")); return; }
    const p = v ? st.get("products", v.productId) : undefined;
    const price = li.originalUnitPriceWithCurrency?.amount ?? li.originalUnitPrice ?? li.priceOverride?.amount ?? v?.price ?? (li.variantId ? 0 : undefined);
    if (!v && blank(li.title)) { errs.push(ue(["lineItems", i, "title"], "Merchandise title is empty.", "INVALID")); return; }
    if (price == null || num(price) < 0) { errs.push(ue(["lineItems", i, "originalUnitPrice"], "Cannot send negative price for line_item", "INVALID")); return; }
    const unit = num(price);
    let disc = 0;
    if (li.appliedDiscount) disc = li.appliedDiscount.valueType === "PERCENTAGE" ? round2(unit * li.quantity * num(li.appliedDiscount.value) / 100) : round2(num(li.appliedDiscount.value));
    out.push({
      __typename: "DraftOrderLineItem", id: st.newId("DraftOrderLineItem"), title: li.title ?? p?.title ?? "Custom item", variantTitle: v && v.title !== "Default Title" ? v.title : null, quantity: li.quantity, sku: v?.sku ?? li.sku ?? null,
      variantId: v?.id ?? null, productId: p?.id ?? null, unitPrice: unit, appliedDiscountAmount: disc, requiresShipping: li.requiresShipping ?? true, taxable: li.taxable ?? true, vendor: p?.vendor ?? null, isGiftCard: false, custom: !v,
    });
  });
  return out;
}
function applyDraftFields(ctx: Ctx, d: Rec, inp: Rec, errs: Rec[]): void {
  const st = ctx.store;
  if (has(inp, "email")) { if (inp.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(inp.email)) errs.push(ue(["email"], "Email is invalid", "INVALID")); else d.email = inp.email; }
  if (has(inp, "note")) d.note = inp.note;
  if (has(inp, "tags")) d.tags = normTags(inp.tags);
  if (has(inp, "phone")) d.phone = inp.phone;
  if (inp.customerId || inp.purchasingEntity?.customerId) {
    const cid = inp.customerId ?? inp.purchasingEntity.customerId;
    const c = st.get("customers", cid);
    if (!c) errs.push(ue(["purchasingEntity", "customerId"], "Customer does not exist", "INVALID"));
    else { d.customerId = c.id; d.email = d.email ?? c.email; }
  }
  if (inp.shippingAddress) d.shippingAddress = mailing(inp.shippingAddress);
  if (inp.billingAddress) d.billingAddress = mailing(inp.billingAddress);
  if (inp.shippingLine) d.shippingPrice = num(inp.shippingLine.price);
  if (inp.appliedDiscount) d.appliedDiscount = inp.appliedDiscount;
  if (has(inp, "taxExempt")) d.taxExempt = !!inp.taxExempt;
  if (inp.lineItems) {
    const lines = buildDraftLines(ctx, inp.lineItems, errs);
    if (!errs.length) d.lineItems = lines;
  }
  for (const m of inp.metafields ?? []) if (m.key && m.value != null) setMetafield(st, d.id, m.namespace ?? "custom", m.key, m.value, m.type);
  // order-level discount
  const ad = d.appliedDiscount;
  const sub = (d.lineItems as Rec[]).reduce((s, l) => s + l.unitPrice * l.quantity - l.appliedDiscountAmount, 0);
  d.discountTotal = ad ? (ad.valueType === "PERCENTAGE" ? round2(sub * num(ad.value) / 100) : round2(num(ad.value))) : 0;
}

M("draftOrderCreate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.input as Rec;
  if (!inp.lineItems?.length) return payload({ draftOrder: null }, [ue(null, "Add at least 1 product", "INVALID")]);
  const at = st.stamp();
  const n = ++st.draftSeq;
  const d: Rec = {
    __typename: "DraftOrder", id: st.newId("DraftOrder"), name: `#D${n}`, number: n, status: "OPEN", createdAt: at, updatedAt: at, completedAt: null, currencyCode: st.currency, presentmentCurrencyCode: st.currency,
    lineItems: [], tags: [], email: null, note: null, customerId: null, orderId: null, shippingPrice: 0, taxRate: 0, discountTotal: 0, invoiceUrl: `https://${st.shop.myshopifyDomain}/invoices/${n}`,
    shippingAddress: null, billingAddress: null, taxExempt: false, appliedDiscount: null, ready: true, phone: null,
  };
  const errs: Rec[] = [];
  applyDraftFields(ctx, d, inp, errs);
  if (errs.length) return payload({ draftOrder: null }, errs);
  st.put("draftOrders", d);
  st.recomputeDraft(d);
  return payload({ draftOrder: d });
}, ["write_draft_orders"]);

M("draftOrderUpdate", (_s, a, ctx) => {
  const st = ctx.store;
  const d = st.get("draftOrders", a.id);
  if (!d) return payload({ draftOrder: null }, [ue(["id"], "Draft order does not exist", "INVALID")]);
  if (d.status === "COMPLETED") return payload({ draftOrder: null }, [ue(null, "Draft order is completed and can't be edited", "INVALID")]);
  const errs: Rec[] = [];
  if (a.input.lineItems && !a.input.lineItems.length) errs.push(ue(null, "Add at least 1 product", "INVALID"));
  applyDraftFields(ctx, d, a.input, errs);
  if (errs.length) return payload({ draftOrder: null }, errs);
  st.recomputeDraft(d);
  return payload({ draftOrder: d });
}, ["write_draft_orders"]);

M("draftOrderDelete", (_s, a, ctx) => {
  const id = a.input.id;
  if (!ctx.store.get("draftOrders", id)) return payload({ deletedId: null }, [ue(["id"], "Draft order does not exist", "INVALID")]);
  ctx.store.remove("draftOrders", id);
  return payload({ deletedId: id });
}, ["write_draft_orders"]);

M("draftOrderComplete", (_s, a, ctx) => {
  const st = ctx.store;
  const d = st.get("draftOrders", a.id);
  if (!d) return payload({ draftOrder: null }, [ue(["id"], "Draft order does not exist", "INVALID")]);
  if (d.status === "COMPLETED") return payload({ draftOrder: d }, [ue(null, "Draft order is already completed", "INVALID")]);
  if (!(d.lineItems as Rec[]).length) return payload({ draftOrder: d }, [ue(null, "Draft order has no line items", "INVALID")]);
  const o = st.insertOrder({
    customerId: d.customerId, email: d.email, tags: d.tags, note: d.note, shippingPrice: d.shippingPrice, taxRate: d.taxRate, discountTotal: d.discountTotal + (d.lineItems as Rec[]).reduce((s, l) => s + l.appliedDiscountAmount, 0),
    financial: a.paymentPending ? "pending" : "paid", commitInventory: true, sourceName: a.sourceName ?? "shopify_draft_order", shippingAddress: d.shippingAddress,
    lineItems: (d.lineItems as Rec[]).map((l) => ({ variantId: l.variantId, title: l.title, quantity: l.quantity, unitPrice: l.unitPrice, sku: l.sku, discount: l.appliedDiscountAmount, requiresShipping: l.requiresShipping })),
  });
  d.status = "COMPLETED"; d.completedAt = st.stamp(); d.orderId = o.id; d.updatedAt = d.completedAt;
  return payload({ draftOrder: d });
}, ["write_draft_orders"]);

/* ------------------------------ fulfillment ------------------------------ */

M("fulfillmentCreate", (_s, a, ctx) => {
  const st = ctx.store, inp = a.fulfillment as Rec;
  const errs: Rec[] = [];
  const plan: Array<{ fo: Rec; order: Rec; picks: Array<{ id: string; quantity: number }> | null }> = [];
  (inp.lineItemsByFulfillmentOrder as Rec[]).forEach((x, i) => {
    const fo = st.get("fulfillmentOrders", x.fulfillmentOrderId);
    if (!fo) { errs.push(ue(["fulfillment", "lineItemsByFulfillmentOrder", i, "fulfillmentOrderId"], "Fulfillment order does not exist.", "INVALID")); return; }
    if (fo.status !== "OPEN" && fo.status !== "IN_PROGRESS") { errs.push(ue(["fulfillment", "lineItemsByFulfillmentOrder", i, "fulfillmentOrderId"], `Fulfillment order is not in a fulfillable state (${fo.status.toLowerCase()}).`, "INVALID")); return; }
    let picks: Array<{ id: string; quantity: number }> | null = null;
    if (x.fulfillmentOrderLineItems) {
      picks = [];
      for (const p of x.fulfillmentOrderLineItems as Rec[]) {
        const fl = fo.lineItems.find((l: Rec) => l.id === p.id);
        if (!fl) { errs.push(ue(["fulfillment", "lineItemsByFulfillmentOrder", i, "fulfillmentOrderLineItems"], "Fulfillment order line item does not exist.", "INVALID")); continue; }
        if (p.quantity > fl.remainingQuantity || p.quantity < 1) { errs.push(ue(["fulfillment", "lineItemsByFulfillmentOrder", i, "fulfillmentOrderLineItems"], `Quantity must be between 1 and the remaining quantity (${fl.remainingQuantity}).`, "INVALID")); continue; }
        picks.push({ id: p.id, quantity: p.quantity });
      }
    }
    plan.push({ fo, order: st.get("orders", fo.orderId)!, picks });
  });
  if (errs.length) return payload({ fulfillment: null }, errs);
  const t = inp.trackingInfo;
  const tracking = t && (t.number || t.url || t.company) ? { __typename: "FulfillmentTrackingInfo", number: t.number ?? t.numbers?.[0] ?? null, url: t.url ?? t.urls?.[0] ?? null, company: t.company ?? null } : null;
  let f: Rec | null = null;
  for (const p of plan) f = st.fulfillOrderItems(p.order, p.fo, p.picks, { tracking });
  return payload({ fulfillment: f });
}, FO_WRITE);

export const _numId = numId;
