// Mutation risk and approval policy (docs/SHOPIFY.md "risk.ts"). Pure: no network, no DB. The caller may enrich titles.
import type { ShopifyApprovalMode, ShopifyRisk } from "@hermes/protocol";
import catalog from "./mutation-catalog.json";
import type { ClientIdentity, MutationClassification, TopLevelCall } from "./types";

export type Impact = MutationClassification["impact"];
export const IMPACT_ORDER: Impact[] = ["internal", "storefront", "customer", "money", "destructive"];
export const MUTATION_CATALOG = catalog as Record<string, { title: string; impact: Impact; risk?: ShopifyRisk }>;

export const BULK_ITEM_THRESHOLD = 50;
export const INVENTORY_UNITS_THRESHOLD = 500;

const rank = (i: Impact) => IMPACT_ORDER.indexOf(i);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** First string/number found under any of `keys`, searching args and one level of nested input objects. */
function pick(args: unknown, keys: string[]): string | null {
  if (!isObj(args)) return null;
  for (const k of keys) { const v = args[k]; if (typeof v === "string" || typeof v === "number") return String(v); }
  for (const v of Object.values(args)) {
    if (isObj(v)) { const r = pick(v, keys); if (r) return r; }
  }
  return null;
}
const gidTail = (gid: string | null) => (gid ? gid.split("/").pop()!.split("?")[0]! : null);

function money(amount: unknown, currency?: unknown): string | null {
  const n = typeof amount === "string" || typeof amount === "number" ? Number(amount) : NaN;
  if (!Number.isFinite(n)) return null;
  if (typeof currency === "string" && /^[A-Z]{3}$/.test(currency)) {
    try { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n); } catch { /* fall through */ }
    return `${n.toFixed(2)} ${currency}`;
  }
  return n.toFixed(2);
}
function sumMoney(list: unknown, amountKey: string[], currency?: unknown): string | null {
  if (!Array.isArray(list) || !list.length) return null;
  let total = 0, cur = currency, any = false;
  for (const e of list) {
    if (!isObj(e)) continue;
    let a: unknown = e;
    for (const k of amountKey) a = isObj(a) ? a[k] : undefined;
    const n = Number(a);
    if (Number.isFinite(n)) { total += n; any = true; }
    if (!cur && isObj(e[amountKey[0]!]) && typeof (e[amountKey[0]!] as any).currencyCode === "string") cur = (e[amountKey[0]!] as any).currencyCode;
  }
  return any ? money(total, cur) : null;
}

/** Longest array anywhere in args (a bulk input). */
function maxArrayLen(v: unknown): number {
  if (Array.isArray(v)) return Math.max(v.length, ...v.map(maxArrayLen), 0);
  if (isObj(v)) return Math.max(0, ...Object.values(v).map(maxArrayLen));
  return 0;
}

interface HighRule { reasons: string[] }
function dynamicHigh(call: TopLevelCall): HighRule {
  const reasons: string[] = [];
  const n = maxArrayLen(call.args);
  if (n > BULK_ITEM_THRESHOLD) reasons.push(`Bulk change: ${n} items in one call`);
  const f = call.field;
  if (f === "inventoryAdjustQuantities" || f === "inventoryMoveQuantities") {
    const changes = (call.args.input as any)?.changes;
    if (Array.isArray(changes)) {
      const sum = changes.reduce((s: number, c: any) => s + Math.abs(Number(c?.delta ?? c?.quantity) || 0), 0);
      if (sum > INVENTORY_UNITS_THRESHOLD) reasons.push(`Large inventory change: ${sum} units in total`);
    }
  }
  if (f === "inventorySetQuantities" || f === "inventorySetOnHandQuantities") {
    const list = (call.args.input as any)?.quantities ?? (call.args.input as any)?.setQuantities;
    if (Array.isArray(list)) {
      // delta is only known when changeFromQuantity is given; otherwise an absolute quantity above the threshold counts as large
      const sum = list.reduce((s: number, q: any) => s + (q?.changeFromQuantity != null ? Math.abs(Number(q.quantity) - Number(q.changeFromQuantity)) || 0 : Math.abs(Number(q?.quantity) || 0)), 0);
      if (sum > INVENTORY_UNITS_THRESHOLD) reasons.push(`Large inventory change: up to ${sum} units in total`);
    }
  }
  if (f === "draftOrderComplete" && call.args.paymentPending !== true) reasons.push("Completes the draft order with payment");
  return { reasons };
}

/** A specific merchant-readable title when the arguments allow it, else null (catalog title is used). */
function specificTitle(call: TopLevelCall): string | null {
  const a = call.args, input = isObj(a.input) ? a.input : {};
  const orderRef = (...keys: string[]) => { const t = gidTail(pick(a, keys)); return t ? ` order ${t}` : " an order"; };
  switch (call.field) {
    case "refundCreate": {
      const m = sumMoney(input.transactions, ["amount"], input.currency);
      return `Refund${m ? ` ${m}` : ""} on${orderRef("orderId")}`;
    }
    case "returnRefund": {
      const li = isObj(a.returnRefundInput) ? a.returnRefundInput : {};
      const m = sumMoney(li.orderTransactions, ["transactionAmount", "amount"], (li.orderTransactions as any)?.[0]?.transactionAmount?.currencyCode);
      return `Refund${m ? ` ${m}` : ""} for a return`;
    }
    case "orderCapture": { const m = money(input.amount, input.currency); return `Capture${m ? ` ${m}` : " a payment"} on${orderRef("id")}`; }
    case "orderMarkAsPaid": return `Mark${orderRef("id")} as paid`;
    case "orderCreateManualPayment": { const m = isObj(a.amount) ? money(a.amount.amount, a.amount.currencyCode) : null; return `Record${m ? ` ${m}` : " a"} manual payment on${orderRef("id")}`; }
    case "orderCancel": return `Cancel${orderRef("orderId")}${a.restock ? " and restock items" : ""}`;
    case "orderDelete": return `Delete${orderRef("orderId")}`;
    case "orderEditCommit": return `Save edits to${orderRef("id")}`;
    case "draftOrderComplete": return `Complete draft order ${gidTail(pick(a, ["id"])) ?? ""}`.trim();
    case "giftCardCreate": { const m = money(input.initialValue); return `Create a gift card${m ? ` worth ${m}` : ""}`; }
    case "giftCardCredit": { const c = isObj(a.creditInput) ? a.creditInput : {}; const m = isObj(c.creditAmount) ? money(c.creditAmount.amount, c.creditAmount.currencyCode) : null; return `Add${m ? ` ${m}` : " funds"} to a gift card`; }
    case "giftCardDebit": { const c = isObj(a.debitInput) ? a.debitInput : {}; const m = isObj(c.debitAmount) ? money(c.debitAmount.amount, c.debitAmount.currencyCode) : null; return `Remove${m ? ` ${m}` : " funds"} from a gift card`; }
    case "storeCreditAccountCredit": { const c = isObj(a.creditInput) ? a.creditInput : {}; const m = isObj(c.creditAmount) ? money(c.creditAmount.amount, c.creditAmount.currencyCode) : null; return `Add${m ? ` ${m}` : ""} store credit`; }
    case "storeCreditAccountDebit": { const c = isObj(a.debitInput) ? a.debitInput : {}; const m = isObj(c.debitAmount) ? money(c.debitAmount.amount, c.debitAmount.currencyCode) : null; return `Remove${m ? ` ${m}` : ""} store credit`; }
    case "productDelete": { const t = gidTail(pick(a, ["id"])); return `Delete product${t ? ` ${t}` : ""}`; }
    case "productUpdate": case "productCreate": case "productSet": {
      const p = isObj(a.product) ? a.product : isObj(a.input) ? a.input : {};
      const title = typeof p.title === "string" ? p.title : null;
      if (title) return `${call.field === "productUpdate" ? "Update" : "Create"} product “${title.slice(0, 80)}”`;
      return null;
    }
    case "themePublish": { const t = gidTail(pick(a, ["id"])); return `Publish theme${t ? ` ${t}` : ""} (goes live)`; }
    case "tagsAdd": case "tagsRemove": {
      const tags = Array.isArray(a.tags) ? a.tags.map(String).slice(0, 5).join(", ") : "";
      return `${call.field === "tagsAdd" ? "Add" : "Remove"} tags${tags ? ` (${tags})` : ""}`;
    }
    case "productVariantsBulkUpdate": {
      const n = Array.isArray(a.variants) ? a.variants.length : 0;
      return n ? `Update ${n} product variant${n === 1 ? "" : "s"}` : null;
    }
    default: return null;
  }
}

function detailFor(call: TopLevelCall): string {
  const ids = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string" && v.startsWith("gid://shopify/")) ids.add(v);
    else if (Array.isArray(v)) v.slice(0, 20).forEach(walk);
    else if (isObj(v)) Object.values(v).forEach(walk);
  };
  walk(call.args);
  const list = [...ids].slice(0, 3).join(", ");
  const more = ids.size > 3 ? ` (+${ids.size - 3} more)` : "";
  return `${call.field}${list ? `: ${list}${more}` : ""}`;
}

export function classifyMutation(
  calls: TopLevelCall[],
  prefs: { approvalMode: ShopifyApprovalMode; confirmHighRisk: boolean },
  client: ClientIdentity,
): MutationClassification {
  const fields: string[] = [], unknownFields: string[] = [], titles: string[] = [], details: string[] = [];
  let impact: Impact = "internal", high = false, allInternal = true;
  if (!calls.length) { impact = "storefront"; allInternal = false; }
  for (const c of calls) {
    const entry = MUTATION_CATALOG[c.field];
    if (!fields.includes(c.field)) fields.push(c.field);
    const eImpact: Impact = entry?.impact ?? "storefront"; // unknown: fail closed
    if (!entry && !unknownFields.includes(c.field)) unknownFields.push(c.field);
    if (rank(eImpact) > rank(impact)) impact = eImpact;
    if (eImpact !== "internal") allInternal = false;
    if (entry?.risk === "high") high = true;
    const dyn = dynamicHigh(c);
    if (dyn.reasons.length) { high = true; details.push(...dyn.reasons); }
    titles.push(specificTitle(c) ?? entry?.title ?? `Run ${c.field}`);
    details.push(detailFor(c));
  }
  if (unknownFields.length) details.push(`Not in the known change list: ${unknownFields.join(", ")}`);
  const uniq = [...new Set(titles)];
  const title = uniq.length <= 3 ? uniq.join("; ") : `${uniq.slice(0, 3).join("; ")} (+${uniq.length - 3} more)`;
  const risk: ShopifyRisk = high ? "high" : "normal";

  const external = client.kind === "claude_code" || client.kind === "codex";
  let requiresApproval: boolean;
  switch (prefs.approvalMode) {
    case "all_mutations": requiresApproval = true; break;
    case "storefront": requiresApproval = !allInternal || high; break;
    default: requiresApproval = high && prefs.confirmHighRisk; break; // full_auto
  }
  if (external && high) requiresApproval = true;
  return { risk, title, details, impact, fields, requiresApproval, unknownFields };
}
