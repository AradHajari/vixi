import { describe, expect, it } from "vitest";
import { gql, makeMock } from "./test-utils.js";

type M = ReturnType<typeof makeMock>;
const ORDER = `id name displayFinancialStatus displayFulfillmentStatus cancelledAt closed
  totalPriceSet { shopMoney { amount } } subtotalPriceSet { shopMoney { amount } } totalTaxSet { shopMoney { amount } } totalShippingPriceSet { shopMoney { amount } }
  totalReceivedSet { shopMoney { amount } } totalRefundedSet { shopMoney { amount } } currentTotalPriceSet { shopMoney { amount } } netPaymentSet { shopMoney { amount } } totalOutstandingSet { shopMoney { amount } }
  lineItems(first: 10) { nodes { id title quantity currentQuantity refundableQuantity unfulfilledQuantity variant { id } } }
  transactions { id kind status amountSet { shopMoney { amount } } }`;
const amt = (x: any) => Number(x.shopMoney.amount);
const orderById = async (m: M, id: string) => (await gql(m, `{ order(id: "${id}") { ${ORDER} } }`)).order;
const paidOrder = async (m: M, extra = "") => (await gql(m, `{ orders(first: 5, query: "financial_status:paid fulfillment_status:unfulfilled ${extra}") { nodes { ${ORDER} } } }`)).orders.nodes[0];

describe("orders read model", () => {
  it("exposes line items, totals, statuses and the customer", async () => {
    const m = makeMock();
    const d = await gql(m, `{ orders(first: 3, reverse: true) { nodes { ${ORDER} customer { email numberOfOrders } } } }`);
    for (const o of d.orders.nodes) {
      expect(o.name).toMatch(/^#10\d\d$/);
      expect(o.lineItems.nodes.length).toBeGreaterThan(0);
      const sub = amt(o.subtotalPriceSet), ship = amt(o.totalShippingPriceSet), tax = amt(o.totalTaxSet);
      expect(amt(o.totalPriceSet)).toBeCloseTo(sub + ship + tax, 2);
      expect(o.customer.email).toContain("@");
    }
  });

  it("filters by financial status, fulfillment status and tag", async () => {
    const m = makeMock();
    const all = (await gql(m, `{ orders(first: 100) { nodes { displayFinancialStatus displayFulfillmentStatus tags } } }`)).orders.nodes;
    const kinds = new Set(all.map((o: any) => o.displayFinancialStatus));
    expect(kinds.has("PAID") && kinds.has("PENDING") && kinds.has("REFUNDED")).toBe(true);
    const count = async (q: string) => (await gql(m, `{ ordersCount(query: "${q}") { count } }`)).ordersCount.count;
    expect(await count("financial_status:paid")).toBe(all.filter((o: any) => o.displayFinancialStatus === "PAID").length);
    expect(await count("financial_status:refunded")).toBe(all.filter((o: any) => o.displayFinancialStatus === "REFUNDED").length);
    expect(await count("fulfillment_status:fulfilled")).toBe(all.filter((o: any) => o.displayFulfillmentStatus === "FULFILLED").length);
    expect(await count("tag:gift")).toBe(all.filter((o: any) => o.tags.includes("gift")).length);
    expect(await count("status:cancelled")).toBe(1);
  });

  it("orders ordersCount-based customers: repeat buyers have several orders, lapsed ones only old ones", async () => {
    const m = makeMock();
    const rep = (await gql(m, `{ customers(first: 50, query: "orders_count:>=3") { nodes { numberOfOrders } } }`)).customers.nodes;
    expect(rep.length).toBeGreaterThanOrEqual(5);
    const none = (await gql(m, `{ customers(first: 50, query: "orders_count:0") { nodes { id } } }`)).customers.nodes;
    expect(none.length).toBeGreaterThan(5);
  });
});

describe("refunds", () => {
  it("refunding one line item moves order totals and status to PARTIALLY_REFUNDED", async () => {
    const m = makeMock();
    const o = await paidOrder(m);
    const li = o.lineItems.nodes[0];
    const unit = amt((await gql(m, `{ order(id: "${o.id}") { lineItems(first: 1) { nodes { originalUnitPriceSet { shopMoney { amount } } } } } }`)).order.lineItems.nodes[0].originalUnitPriceSet);
    const expected = Math.round(unit * 1 * 1.08 * 100) / 100;
    const r = await gql(m, `mutation($i: RefundInput!) { refundCreate(input: $i) { refund { id totalRefundedSet { shopMoney { amount } } refundLineItems(first: 5) { nodes { quantity lineItem { id } } } } order { ${ORDER} } userErrors { field message } } }`, {
      i: { orderId: o.id, note: "oops", refundLineItems: [{ lineItemId: li.id, quantity: 1, restockType: "NO_RESTOCK" }], transactions: [{ orderId: o.id, kind: "REFUND", gateway: "bogus", amount: String(expected) }] },
    });
    expect(r.refundCreate.userErrors).toEqual([]);
    const after = r.refundCreate.order;
    expect(amt(after.totalRefundedSet)).toBeCloseTo(expected, 2);
    expect(amt(after.netPaymentSet)).toBeCloseTo(amt(o.totalReceivedSet) - expected, 2);
    expect(amt(after.currentTotalPriceSet)).toBeCloseTo(amt(o.totalPriceSet) - expected, 2);
    expect(after.displayFinancialStatus).toBe("PARTIALLY_REFUNDED");
    expect(after.lineItems.nodes[0].currentQuantity).toBe(li.quantity - 1);
    expect(after.transactions.at(-1)).toMatchObject({ kind: "REFUND", status: "SUCCESS" });
    expect(r.refundCreate.refund.refundLineItems.nodes[0].lineItem.id).toBe(li.id);
    expect(amt((await orderById(m, o.id)).totalRefundedSet)).toBeCloseTo(expected, 2);
  });

  it("a full refund flips the order to REFUNDED and updates the customer's spend", async () => {
    const m = makeMock();
    const o = await paidOrder(m);
    const cust = (await gql(m, `{ order(id: "${o.id}") { customer { id amountSpent { amount } } } }`)).order.customer;
    const total = amt(o.totalReceivedSet);
    const r = await gql(m, `mutation($i: RefundInput!) { refundCreate(input: $i) { order { displayFinancialStatus totalRefundedSet { shopMoney { amount } } } userErrors { message } } }`, {
      i: { orderId: o.id, refundLineItems: o.lineItems.nodes.map((l: any) => ({ lineItemId: l.id, quantity: l.quantity })), shipping: { fullRefund: true }, transactions: [{ orderId: o.id, kind: "REFUND", gateway: "bogus", amount: String(total) }] },
    });
    expect(r.refundCreate.userErrors).toEqual([]);
    expect(r.refundCreate.order.displayFinancialStatus).toBe("REFUNDED");
    const after = (await gql(m, `{ customer(id: "${cust.id}") { amountSpent { amount } } }`)).customer;
    expect(Number(after.amountSpent.amount)).toBeCloseTo(Number(cust.amountSpent.amount) - total, 2);
  });

  it("rejects over-refunds and quantities beyond what was bought", async () => {
    const m = makeMock();
    const o = await paidOrder(m);
    const run = (i: any) => gql(m, `mutation($i: RefundInput!) { refundCreate(input: $i) { refund { id } userErrors { field message } } }`, { i });
    const over = await run({ orderId: o.id, transactions: [{ orderId: o.id, kind: "REFUND", gateway: "bogus", amount: String(amt(o.totalReceivedSet) + 1) }] });
    expect(over.refundCreate.userErrors[0].message).toMatch(/greater than net payment received/);
    const li = o.lineItems.nodes[0];
    const qty = await run({ orderId: o.id, refundLineItems: [{ lineItemId: li.id, quantity: li.quantity + 1 }] });
    expect(qty.refundCreate.userErrors[0]).toMatchObject({ field: ["refundLineItems", "0", "quantity"], message: "Quantity cannot refund more items than were purchased" });
    const unknown = await run({ orderId: "gid://shopify/Order/404" });
    expect(unknown.refundCreate.userErrors[0].message).toBe("Order does not exist");
  });

  it("suggestedRefund computes subtotal, tax and the maximum refundable", async () => {
    const m = makeMock();
    const o = await paidOrder(m);
    const li = o.lineItems.nodes[0];
    const d = await gql(m, `{ order(id: "${o.id}") { suggestedRefund(refundLineItems: [{ lineItemId: "${li.id}", quantity: 1 }]) { subtotalSet { shopMoney { amount } } totalTaxSet { shopMoney { amount } } amountSet { shopMoney { amount } } maximumRefundableSet { shopMoney { amount } } } } }`);
    const s = d.order.suggestedRefund;
    expect(amt(s.amountSet)).toBeCloseTo(amt(s.subtotalSet) + amt(s.totalTaxSet), 2);
    expect(amt(s.maximumRefundableSet)).toBeCloseTo(amt(o.totalReceivedSet), 2);
  });

  it("restocking a refund line puts units back into available inventory", async () => {
    const m = makeMock();
    const d = await gql(m, `{ locations(first: 5) { nodes { id name } } }`);
    const main = d.locations.nodes.find((l: any) => l.name === "Main Warehouse").id;
    const o = await paidOrder(m);
    const li = o.lineItems.nodes[0];
    const stock = async () => (await gql(m, `{ productVariant(id: "${li.variant.id}") { inventoryQuantity } }`)).productVariant.inventoryQuantity;
    const before = await stock();
    await gql(m, `mutation($i: RefundInput!) { refundCreate(input: $i) { userErrors { message } } }`, { i: { orderId: o.id, refundLineItems: [{ lineItemId: li.id, quantity: 1, restockType: "RETURN", locationId: main }] } });
    expect(await stock()).toBe(before + 1);
  });
});

describe("order mutations", () => {
  it("orderUpdate edits note, tags and email, with validation", async () => {
    const m = makeMock();
    const o = await paidOrder(m);
    const r = await gql(m, `mutation { orderUpdate(input: { id: "${o.id}", note: "Gift wrap", tags: ["vip", "a"], email: "new@example.com" }) { order { note tags email } userErrors { message } } }`);
    expect(r.orderUpdate.order).toEqual({ note: "Gift wrap", tags: ["a", "vip"], email: "new@example.com" });
    const bad = await gql(m, `mutation { orderUpdate(input: { id: "${o.id}", email: "nope" }) { order { id } userErrors { field message } } }`);
    expect(bad.orderUpdate.userErrors[0]).toMatchObject({ field: ["email"], message: "Email is invalid" });
    const none = await gql(m, `mutation { orderUpdate(input: { id: "gid://shopify/Order/404", note: "x" }) { userErrors { message } } }`);
    expect(none.orderUpdate.userErrors[0].message).toBe("Order does not exist");
  });

  it("orderMarkAsPaid settles a pending order exactly once", async () => {
    const m = makeMock();
    const o = (await gql(m, `{ orders(first: 5, query: "financial_status:pending status:open") { nodes { ${ORDER} } } }`)).orders.nodes[0];
    expect(amt(o.totalOutstandingSet)).toBeCloseTo(amt(o.totalPriceSet), 2);
    const r = await gql(m, `mutation { orderMarkAsPaid(input: { id: "${o.id}" }) { order { displayFinancialStatus totalOutstandingSet { shopMoney { amount } } transactions { kind } } userErrors { message } } }`);
    expect(r.orderMarkAsPaid.order.displayFinancialStatus).toBe("PAID");
    expect(amt(r.orderMarkAsPaid.order.totalOutstandingSet)).toBe(0);
    const again = await gql(m, `mutation { orderMarkAsPaid(input: { id: "${o.id}" }) { userErrors { message } } }`);
    expect(again.orderMarkAsPaid.userErrors[0].message).toBe("Order cannot be marked as paid.");
  });

  it("orderCancel with refund and restock refunds the money and returns stock", async () => {
    const m = makeMock();
    const o = await paidOrder(m);
    const li = o.lineItems.nodes[0];
    const stock = async () => (await gql(m, `{ productVariant(id: "${li.variant.id}") { inventoryQuantity } }`)).productVariant.inventoryQuantity;
    const before = await stock();
    const r = await gql(m, `mutation { orderCancel(orderId: "${o.id}", restock: true, reason: CUSTOMER, refund: true) { job { done } orderCancelUserErrors { message } userErrors { message } } }`);
    expect(r.orderCancel.userErrors).toEqual([]);
    const after = await orderById(m, o.id);
    expect(after.cancelledAt).not.toBeNull();
    expect(after.displayFinancialStatus).toBe("REFUNDED");
    expect(amt(after.totalRefundedSet)).toBeCloseTo(amt(o.totalReceivedSet), 2);
    expect(await stock()).toBe(before + li.quantity);
    const again = await gql(m, `mutation { orderCancel(orderId: "${o.id}", restock: false, reason: OTHER) { userErrors { message } } }`);
    expect(again.orderCancel.userErrors[0].message).toMatch(/already been cancelled/);
  });

  it("captures an authorization in parts and refuses to over-capture", async () => {
    const m = makeMock();
    const st = m.store;
    const v = st.list("variants")[0]!;
    const o = st.insertOrder({ customerId: st.list("customers")[0]!.id, lineItems: [{ variantId: v.id, quantity: 2 }], financial: "authorized", taxRate: 0, shippingPrice: 0 });
    const read = async () => orderById(m, o.id);
    let cur = await read();
    expect(cur.displayFinancialStatus).toBe("AUTHORIZED");
    const parent = cur.transactions[0];
    const total = amt(cur.totalPriceSet);
    const cap = (amount: number) => gql(m, `mutation { orderCapture(input: { id: "${o.id}", parentTransactionId: "${parent.id}", amount: "${amount}" }) { transaction { kind } userErrors { message } } }`);
    await cap(total / 2);
    cur = await read();
    expect(cur.displayFinancialStatus).toBe("PARTIALLY_PAID");
    expect(amt(cur.totalOutstandingSet)).toBeCloseTo(total / 2, 2);
    const over = await cap(total);
    expect(over.orderCapture.userErrors[0].message).toMatch(/capturable amount/);
    const rest = await cap(total / 2);
    expect(rest.orderCapture.userErrors).toEqual([]);
    expect((await read()).displayFinancialStatus).toBe("PAID");
  });
});

describe("draft orders", () => {
  it("create -> update -> complete turns the draft into a committed order", async () => {
    const m = makeMock();
    const v = (await gql(m, `{ productVariants(first: 1, query: "sku:CLASSI-M") { nodes { id price inventoryQuantity } } }`)).productVariants.nodes[0];
    const c = (await gql(m, `{ customers(first: 1) { nodes { id email } } }`)).customers.nodes[0];
    const created = await gql(m, `mutation($i: DraftOrderInput!) { draftOrderCreate(input: $i) { draftOrder { id name status subtotalPriceSet { shopMoney { amount } } totalPriceSet { shopMoney { amount } } lineItems(first: 5) { nodes { title quantity } } } userErrors { field message } } }`, {
      i: { purchasingEntity: { customerId: c.id }, lineItems: [{ variantId: v.id, quantity: 2 }, { title: "Engraving", originalUnitPrice: "5.00", quantity: 1 }], note: "phone order" },
    });
    expect(created.draftOrderCreate.userErrors).toEqual([]);
    const d = created.draftOrderCreate.draftOrder;
    expect(d.status).toBe("OPEN");
    expect(Number(d.subtotalPriceSet.shopMoney.amount)).toBeCloseTo(Number(v.price) * 2 + 5, 2);
    const upd = await gql(m, `mutation($id: ID!, $i: DraftOrderInput!) { draftOrderUpdate(id: $id, input: $i) { draftOrder { totalPriceSet { shopMoney { amount } } shippingLine: totalShippingPriceSet { shopMoney { amount } } } userErrors { message } } }`, { id: d.id, i: { shippingLine: { title: "Express", price: "9.00" } } });
    expect(Number(upd.draftOrderUpdate.draftOrder.shippingLine.shopMoney.amount)).toBe(9);
    const done = await gql(m, `mutation { draftOrderComplete(id: "${d.id}") { draftOrder { status order { id name displayFinancialStatus email totalPriceSet { shopMoney { amount } } lineItems(first: 5) { nodes { title } } } } userErrors { message } } }`);
    expect(done.draftOrderComplete.userErrors).toEqual([]);
    const order = done.draftOrderComplete.draftOrder.order;
    expect(done.draftOrderComplete.draftOrder.status).toBe("COMPLETED");
    expect(order.displayFinancialStatus).toBe("PAID");
    expect(order.email).toBe(c.email);
    expect(order.lineItems.nodes.map((l: any) => l.title)).toContain("Engraving");
    const stock = (await gql(m, `{ productVariant(id: "${v.id}") { inventoryQuantity } }`)).productVariant.inventoryQuantity;
    expect(stock).toBe(v.inventoryQuantity - 2);
    const again = await gql(m, `mutation { draftOrderComplete(id: "${d.id}") { userErrors { message } } }`);
    expect(again.draftOrderComplete.userErrors[0].message).toMatch(/already completed/);
    const pending = await gql(m, `mutation($i: DraftOrderInput!) { a: draftOrderCreate(input: $i) { draftOrder { id } } }`, { i: { email: "x@example.com", lineItems: [{ title: "Custom", originalUnitPrice: "1.00", quantity: 1 }] } });
    const p = await gql(m, `mutation { draftOrderComplete(id: "${pending.a.draftOrder.id}", paymentPending: true) { draftOrder { order { displayFinancialStatus } } } }`);
    expect(p.draftOrderComplete.draftOrder.order.displayFinancialStatus).toBe("PENDING");
  });

  it("validates draft orders: no lines, bad variant, bad quantity, bad email", async () => {
    const m = makeMock();
    const run = (i: any) => gql(m, `mutation($i: DraftOrderInput!) { draftOrderCreate(input: $i) { draftOrder { id } userErrors { field message } } }`, { i });
    expect((await run({ lineItems: [] })).draftOrderCreate.userErrors[0].message).toBe("Add at least 1 product");
    expect((await run({ lineItems: [{ variantId: "gid://shopify/ProductVariant/404", quantity: 1 }] })).draftOrderCreate.userErrors[0]).toMatchObject({ field: ["lineItems", "0", "variantId"] });
    expect((await run({ lineItems: [{ title: "x", originalUnitPrice: "1", quantity: 0 }] })).draftOrderCreate.userErrors[0].field).toEqual(["lineItems", "0", "quantity"]);
    expect((await run({ email: "bad", lineItems: [{ title: "x", originalUnitPrice: "1", quantity: 1 }] })).draftOrderCreate.userErrors[0].message).toBe("Email is invalid");
  });
});

describe("fulfillment", () => {
  it("fulfillmentCreate fulfills an open fulfillment order and moves the order to FULFILLED", async () => {
    const m = makeMock();
    const o = await paidOrder(m);
    const fo = (await gql(m, `{ order(id: "${o.id}") { fulfillmentOrders(first: 5) { nodes { id status lineItems(first: 5) { nodes { id remainingQuantity } } assignedLocation { name } } } } }`)).order.fulfillmentOrders.nodes[0];
    expect(fo.status).toBe("OPEN");
    const r = await gql(m, `mutation($f: FulfillmentInput!) { fulfillmentCreate(fulfillment: $f) { fulfillment { id status trackingInfo { number company url } fulfillmentLineItems(first: 5) { nodes { quantity lineItem { id } } } order { displayFulfillmentStatus } } userErrors { message } } }`, {
      f: { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: fo.id }], trackingInfo: { number: "1Z999", company: "UPS", url: "https://track.example/1Z999" }, notifyCustomer: false },
    });
    expect(r.fulfillmentCreate.userErrors).toEqual([]);
    expect(r.fulfillmentCreate.fulfillment).toMatchObject({ status: "SUCCESS", trackingInfo: [{ number: "1Z999", company: "UPS" }] });
    expect(r.fulfillmentCreate.fulfillment.order.displayFulfillmentStatus).toBe("FULFILLED");
    const again = await gql(m, `mutation($f: FulfillmentInput!) { fulfillmentCreate(fulfillment: $f) { userErrors { message } } }`, { f: { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: fo.id }] } });
    expect(again.fulfillmentCreate.userErrors[0].message).toMatch(/not in a fulfillable state/);
  });

  it("supports partial fulfillment by line item quantity", async () => {
    const m = makeMock();
    const st = m.store;
    const v = st.list("variants")[0]!;
    const o = st.insertOrder({ customerId: st.list("customers")[0]!.id, lineItems: [{ variantId: v.id, quantity: 3 }] });
    const fo = (await gql(m, `{ order(id: "${o.id}") { fulfillmentOrders(first: 1) { nodes { id lineItems(first: 5) { nodes { id } } } } } }`)).order.fulfillmentOrders.nodes[0];
    const run = (q: number) => gql(m, `mutation($f: FulfillmentInput!) { fulfillmentCreate(fulfillment: $f) { fulfillment { order { displayFulfillmentStatus } } userErrors { message } } }`, { f: { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: fo.id, fulfillmentOrderLineItems: [{ id: fo.lineItems.nodes[0].id, quantity: q }] }] } });
    expect((await run(1)).fulfillmentCreate.fulfillment.order.displayFulfillmentStatus).toBe("PARTIALLY_FULFILLED");
    expect((await run(5)).fulfillmentCreate.userErrors[0].message).toMatch(/remaining quantity \(2\)/);
    expect((await run(2)).fulfillmentCreate.fulfillment.order.displayFulfillmentStatus).toBe("FULFILLED");
  });

  it("fulfillmentOrders lists only open ones by default", async () => {
    const m = makeMock();
    const open = (await gql(m, `{ fulfillmentOrders(first: 100) { nodes { status } } }`)).fulfillmentOrders.nodes;
    expect(open.length).toBeGreaterThan(3);
    expect(open.every((f: any) => f.status === "OPEN" || f.status === "IN_PROGRESS")).toBe(true);
    const all = (await gql(m, `{ fulfillmentOrders(first: 100, includeClosed: true) { nodes { status } } }`)).fulfillmentOrders.nodes;
    expect(all.length).toBeGreaterThan(open.length);
  });
});
