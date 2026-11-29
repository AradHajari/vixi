// The price line on an approval card for a paid tool (approval.request `cost`): "This costs 2–5 credits · chat total
// 10 of 100 credits", plus a warning line when this call would pass the chat's spend limit. `unit` is the server's own
// label ("credits", "USD", ...): only "credits" is ours to translate.
import type { ApprovalCost } from "@hermes/client";
import { currentLocale, tr, trf } from "@/i18n";

function amount(n: number): string {
  try { return new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 2 }).format(n); } catch { return String(Math.round(n * 100) / 100); }
}

export function costLines(c: ApprovalCost): { text: string; warning: string | null } {
  const price = c.low === c.high ? amount(c.high) : `${amount(c.low)}–${amount(c.high)}`;
  const unit = c.unit.toLowerCase() === "credits" ? tr("credits") : c.unit;
  const vars = { price, unit, spent: amount(c.spent), limit: c.limit === null ? "" : amount(c.limit) };
  const text = c.limit === null
    ? trf("This costs {price} {unit} · chat total {spent} {unit}", vars)
    : trf("This costs {price} {unit} · chat total {spent} of {limit} {unit}", vars);
  return { text, warning: c.over ? tr("This goes past the chat's spend limit") : null };
}
