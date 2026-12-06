// Pure helpers for Settings → Usage (usage-section.tsx): money formatting with small amounts kept readable, change vs
// the previous period, the CSV export of the detail lines, and the chart's scale.
import type { UsageItem } from "@hermes/protocol";

/** Money in the report's currency; amounts under 1 keep up to 3 decimals so a $0.004 day isn't shown as $0.00. */
export function formatCost(n: number, currency: string, locale: string): string {
  const small = n > 0 && n < 1;
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: small ? 3 : 2 }).format(n);
  } catch {
    return `${n.toFixed(small ? 3 : 2)} ${currency}`;
  }
}

/** Compact counts: 1.2K, 34M. */
export function compact(n: number, locale: string): string {
  try { return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(n); } catch { return String(Math.round(n)); }
}

/** Whole-percent change vs the previous period; null when there is nothing to compare with. */
export function changePct(now: number, prev: number): number | null {
  if (prev <= 0) return null;
  return Math.round(((now - prev) / prev) * 100);
}

/** A "nice" top for the chart's axis (1, 2, 2.5 or 5 × 10^n) at or above `max`. */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= max) return m * p;
  return 10 * p;
}

const cell = (v: string | number | null | undefined) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Quote when needed; a leading = + - @ is prefixed so spreadsheets don't run it as a formula.
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export interface CsvLabels {
  headers: { date: string; member: string; type: string; item: string; tier: string; requests: string; inputTokens: string; outputTokens: string; cacheRead: string; cacheWrite: string; units: string; cost: string };
  category: (c: UsageItem["category"]) => string;
  tier: (t: UsageItem["tier"]) => string;
  item: (i: UsageItem) => string;
  member?: (userId: string | undefined) => string;
}

/** The detail lines as CSV (header row first; a member column in the organization view). */
export function usageCsv(items: UsageItem[], currency: string, l: CsvLabels): string {
  const h = l.headers;
  const head = [h.date, ...(l.member ? [h.member] : []), h.type, h.item, h.tier, h.requests, h.inputTokens, h.outputTokens, h.cacheRead, h.cacheWrite, h.units, `${h.cost} (${currency})`];
  const rows = items.map((i) => [
    i.date, ...(l.member ? [l.member(i.userId)] : []), l.category(i.category), l.item(i), l.tier(i.tier),
    i.requests, i.inputTokens, i.outputTokens, i.cacheReadTokens, i.cacheWriteTokens, i.units, i.cost.toFixed(4),
  ]);
  return [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
