// @hermes/protocol writes some user-facing copy itself (approval modes, payment status lines, plan summaries, upgrade
// nudges). The shared package has no i18n, so the app re-renders it from messages (app.lib.proto.*) with the same shape
// and the same English fallback, and the callers swap one import.
import {
  APPROVAL_FLOORS, CONNECTIONS, FEATURE_PLAN, REVIEW_MODES, ROUTE_NAMES, formatMoney, planDef, upgradeMessage as protoUpgrade,
  billingSummary as protoSummary, methodLabel as protoMethod, verificationText as protoVerified,
  paymentStatusText as protoStatus,
  type Billing, type PlanId, type GatedFeature, type Payment, type PaymentMethodSummary, type PaymentRoute, type ReviewModeInfo, type RouteKind,
} from "@hermes/protocol";
import { uiLocale, uiText } from "./ui-text";

const money = (minor: number, currency: string) => { const l = uiLocale(); return formatMoney(minor, currency, !l || l === "en" ? undefined : l); };

export function reviewModes(): ReviewModeInfo[] {
  return REVIEW_MODES.map((m) => ({
    ...m,
    label: uiText(`proto.reviewMode.${m.value}.label`, m.label),
    short: uiText(`proto.reviewMode.${m.value}.short`, m.short),
    description: uiText(`proto.reviewMode.${m.value}.description`, m.description),
  }));
}

export const approvalFloors = (): string[] => APPROVAL_FLOORS.map((f, i) => uiText(`proto.floors.${i}`, f));

export function routeNames(): Record<RouteKind, { title: string; description: string }> {
  const out = {} as Record<RouteKind, { title: string; description: string }>;
  for (const k of Object.keys(ROUTE_NAMES) as RouteKind[]) out[k] = { title: uiText(`proto.routes.${k}.title`, ROUTE_NAMES[k].title), description: uiText(`proto.routes.${k}.description`, ROUTE_NAMES[k].description) };
  return out;
}

export function verificationText(p: Pick<Payment, "verifiedBy">): string | null {
  const en = protoVerified(p);
  return en && p.verifiedBy ? uiText(`proto.verified.${p.verifiedBy}`, en) : en;
}

export function methodLabel(m: PaymentMethodSummary | null | undefined): string {
  if (!m) return uiText("proto.method.none", "No payment method");
  const brand = m.brand ? m.brand[0]!.toUpperCase() + m.brand.slice(1) : uiText("proto.method.card", "Card");
  const w = m.wallet === "apple_pay" ? "applePay" : m.wallet === "google_pay" ? "googlePay" : m.wallet === "link" ? "link" : null;
  const wallet = w ? ` (${uiText(`proto.method.${w}`, protoMethod(m).replace(/^.*\(/, "").replace(/\)$/, ""))})` : "";
  return `${brand} ••${m.last4}${wallet}`;
}

export function routeOptionText(r: Pick<PaymentRoute, "kind" | "label" | "detail">, method?: PaymentMethodSummary | null): string {
  const name = r.label === ROUTE_NAMES[r.kind]?.title ? uiText(`proto.routes.${r.kind}.title`, r.label) : r.label;
  if (r.kind === "network_token") return method ? `${name} · ${methodLabel(method)}` : name;
  return r.detail ? `${name} · ${r.detail}` : name;
}

export function paymentStatusText(p: Parameters<typeof protoStatus>[0]): string {
  const k = (key: string, en: string, vars?: Record<string, string | number>) => uiText(`proto.status.${key}`, en, vars);
  const routed = !!p.route;
  switch (p.status) {
    case "proposed": return k("proposed", "Waiting for your approval");
    case "processing": return k("processing", "Processing…");
    case "requires_action": return k("requires_action", "Confirm with your bank");
    case "authorized": return routed ? k("authorizedRouted", "Approved — waiting for the merchant") : k("authorized", "Approved — completing purchase");
    case "succeeded": return routed && p.merchant
      ? k("succeededAt", "Paid {amount} at {merchant}", { amount: money(p.amountCapturedMinor, p.currency), merchant: p.merchant.name })
      : k("succeeded", "Paid {amount}", { amount: money(p.amountCapturedMinor, p.currency) });
    case "partially_refunded": return k("partiallyRefunded", "Refunded {amount}", { amount: money(p.amountRefundedMinor, p.currency) });
    case "refunded": return k("refunded", "Refunded");
    case "declined": return k("declined", "Declined");
    case "expired": return k("expired", "Expired");
    case "canceled": return k("canceled", "Canceled — not charged");
    case "failed": return p.failureReason ? k("failedWhy", "Failed: {reason}", { reason: p.failureReason }) : k("failed", "Payment failed");
  }
  return protoStatus(p);
}

/** `bare`: without the "it starts with a 1-month free trial" tail (the in-page lock notes). */
export function upgradeMessage(f: GatedFeature, bare = false): string {
  const plan = planDef(FEATURE_PLAN[f]).name;
  const en = protoUpgrade(f);
  return uiText(`proto.${bare ? "upgradeBare" : "upgrade"}.${f}`, bare ? en.replace(/ — it starts with a 1-month free trial\.$/, ".") : en, { plan });
}

export function billingSummary(b: Pick<Billing, "plan" | "status" | "interval">): string {
  const name = planDef(b.plan).name;
  if (b.plan === "free") return name;
  if (b.status === "trialing") return uiText("proto.summary.trial", "{name} · Free trial", { name });
  return uiText(b.interval === "year" ? "proto.summary.yearly" : "proto.summary.monthly", b.interval === "year" ? "{name} · Yearly" : "{name} · Monthly", { name });
}

/** "Everyday" / "Smarter" / "Most capable": the plan's intelligence level. */
export function planLevel(plan: PlanId): string {
  return uiText(`proto.level.${plan}`, planDef(plan).intelligence);
}

/** Connection cards whose catalog name is a description rather than a brand ("Computers", "Payment methods"…): only these have a translated name. */
const GENERIC_CONNECTION_NAMES = new Set(["computers", "payment_methods", "site_logins", "custom_api", "telegram_account", "stripe"]);

/**
 * The protocol's connection catalog (name + unlocks) in the app language. A line is translated only while the server still
 * sends the catalog's English for it (otherwise the server's own text shows); unknown ids come back as they are.
 * `unlocksEn`/`nameEn` keep the English for search and for anything that must stay English (never send the localized copy back).
 */
export function connectionText<T extends { id: string; name: string; unlocks: string[] }>(c: T): T & { unlocksEn: string[]; nameEn: string } {
  const def = CONNECTIONS.find((d) => d.id === c.id);
  const base = { ...c, unlocksEn: c.unlocks, nameEn: c.name };
  if (!def) return base;
  return {
    ...base,
    name: GENERIC_CONNECTION_NAMES.has(c.id) && c.name === def.name ? uiText(`proto.connections.${c.id}.name`, c.name) : c.name,
    unlocks: c.unlocks.map((line, i) => (line === def.unlocks[i] ? uiText(`proto.connections.${c.id}.unlocks.${i}`, line) : line)),
  };
}
