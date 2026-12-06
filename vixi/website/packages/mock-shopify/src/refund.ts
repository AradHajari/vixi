// Refund arithmetic shared by refundCreate, orderCancel and the demo seed.
import type { MockStore } from "./store.js";
import { moneyBag, num, round2, type Rec } from "./util.js";

export interface RefundLineSpec { lineItemId: string; quantity: number; restockType?: string | null; locationId?: string | null }
export interface RefundSpec {
  lines: RefundLineSpec[];
  /** shipping refund amount (pre-tax) */
  shippingAmount?: number;
  /** money actually returned to the customer; omitted = no payment refund (as in Shopify) */
  transactions?: Array<{ amount: number; parentId?: string | null; gateway?: string | null }>;
  note?: string | null;
  at?: string;
}

/** Suggested refund for the given lines: subtotal, tax, shipping. */
export function suggestRefund(order: Rec, lines: RefundLineSpec[], shippingAmount = 0) {
  const taxRate: number = order.taxRate ?? 0;
  let subtotal = 0;
  const detail = lines.map((l) => {
    const li = order.lineItems.find((x: Rec) => x.id === l.lineItemId);
    const unit = li ? li.unitPrice - (li.discountAllocation ?? 0) / Math.max(1, li.quantity) : 0;
    const sub = round2(unit * l.quantity);
    subtotal += sub;
    return { line: l, subtotal: sub, tax: round2(sub * taxRate) };
  });
  const tax = round2(detail.reduce((s, d) => s + d.tax, 0) + shippingAmount * taxRate);
  return { subtotal: round2(subtotal), shipping: shippingAmount, tax, total: round2(subtotal + shippingAmount + tax), detail };
}

export function applyRefund(store: MockStore, order: Rec, spec: RefundSpec): Rec {
  const cur: string = order.currencyCode;
  const at = spec.at ?? store.stamp();
  const sug = suggestRefund(order, spec.lines, spec.shippingAmount ?? 0);
  const refundId = store.newId("Refund");
  const txs: Rec[] = [];
  for (const t of spec.transactions ?? []) {
    const parent = t.parentId ?? order.transactions.find((x: Rec) => (x.kind === "SALE" || x.kind === "CAPTURE") && x.status === "SUCCESS")?.id ?? null;
    const tx: Rec = {
      __typename: "OrderTransaction", id: store.newId("OrderTransaction"), kind: "REFUND", status: "SUCCESS", gateway: t.gateway ?? order.transactions.find((x: Rec) => x.id === parent)?.gateway ?? "manual",
      amount: round2(t.amount), currencyCode: cur, processedAt: at, createdAt: at, parentId: parent, test: order.test, errorCode: null, refundId,
    };
    order.transactions.push(tx);
    txs.push(tx);
  }
  const refund: Rec = {
    __typename: "Refund", id: refundId, orderId: order.id, note: spec.note ?? null, createdAt: at, updatedAt: at,
    refundLineItems: sug.detail.map((d) => ({
      __typename: "RefundLineItem", id: store.newId("RefundLineItem"), lineItemId: d.line.lineItemId, quantity: d.line.quantity, restockType: d.line.restockType ?? "NO_RESTOCK",
      restocked: !!d.line.restockType && d.line.restockType !== "NO_RESTOCK", locationId: d.line.locationId ?? null,
      subtotalSet: moneyBag(d.subtotal, cur), totalTaxSet: moneyBag(d.tax, cur), priceSet: moneyBag(num(order.lineItems.find((x: Rec) => x.id === d.line.lineItemId)?.unitPrice), cur),
    })),
    transactionIds: txs.map((t) => t.id),
    shippingAmount: spec.shippingAmount ?? 0,
    totalRefundedSet: moneyBag(txs.reduce((s, t) => s + t.amount, 0), cur),
  };
  store.put("refunds", refund);
  for (const rl of refund.refundLineItems as Rec[]) {
    if (rl.restocked) {
      const li = order.lineItems.find((x: Rec) => x.id === rl.lineItemId);
      store.restock(li?.variantId, rl.quantity, rl.locationId);
    }
  }
  store.recomputeOrder(order);
  return refund;
}
