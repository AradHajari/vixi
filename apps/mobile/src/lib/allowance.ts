// Today's AI allowance (S7, docs/BILLING.md "Today's allowance"): the words the native card and rows show, from
// GET /v1/usage/plan. Same content and copy as the web card (packages/ui usage-section.tsx `Allowance`): the amount left
// in the money Usage shows, the local reset time, a meter, and what counts. Pure, so it is tested without a device.
import type { PlanUsage } from "@hermes/protocol";
import { currentLocale, tr, trf, trn } from "@/i18n";

export type AllowanceTone = "accent" | "warn" | "danger";

export interface AllowanceView {
  /** "CA$0.68 of CA$0.71 left" / "All CA$0.71 used for today"; percent only on servers without `display`. */
  headline: string;
  /** "Resets at 7:00 PM (in 3 hours)" in the device's language, region and time zone. */
  reset: string;
  /** "96% left · CA$0.03 used today", or null when reached or without `display`. */
  used: string | null;
  /** 0..1 of the allowance used (the meter). */
  fraction: number;
  /** Whole percent left (0..100). */
  leftPct: number;
  tone: AllowanceTone;
  reached: boolean;
  /** A bigger plan exists. */
  canUpgrade: boolean;
}

export const ALLOWANCE_COUNTS = "Counts every AI request: chats, helpers and teams, automations, images, and search and memory.";
export const ALLOWANCE_NOT_COUNTED = "Browser use and voice don't count.";
/** Where the meter turns amber (the web card's 85%). */
export const ALLOWANCE_WARN_AT = 0.85;

const RTL = /^(ar|he|fa|ur)(-|$)/i;
/** The Intl locale: the app's language, but an English device keeps its own region (12 / 24 h, en-CA money). */
const intlLocale = (): string | undefined => (currentLocale() === "en" ? undefined : currentLocale());

/** Whole cents ("CA$0.68"): an allowance reads as a budget, not a per-call cost. Kept one LTR unit inside RTL text. */
export function allowanceMoney(n: number, currency: string, locale: string | undefined = intlLocale()): string {
  let s: string;
  try { s = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n); }
  catch { s = `${currency === "CAD" ? "CA$" : currency === "USD" ? "US$" : `${currency} `}${n.toFixed(2)}`; }
  return locale && RTL.test(locale) ? `⁦${s}⁩` : s;
}

/** "in 3 hours" / "in 57 minutes" / "now": Intl when the engine has RelativeTimeFormat, else the app's own plural strings.
 *  Hours round to the nearest one and minutes round up, exactly like the web card (usage-section.tsx `resetLabel`). Once the
 *  reset time has passed it says "now" (not "in 1 minute") until the refetch the card schedules for the reset lands. */
export function relative(ms: number, locale: string | undefined): string {
  const hours = ms >= 3_600_000;
  const n = hours ? Math.round(ms / 3_600_000) : Math.max(0, Math.ceil(ms / 60_000));
  try {
    const RTF = (Intl as unknown as { RelativeTimeFormat?: typeof Intl.RelativeTimeFormat }).RelativeTimeFormat;
    if (RTF) return n === 0 ? new RTF(locale, { numeric: "auto" }).format(0, "second") : new RTF(locale, { numeric: "auto" }).format(n, hours ? "hour" : "minute");
  } catch { /* fall through */ }
  if (n === 0) return tr("now");
  return hours ? trn(n, "one:in {n} hour|other:in {n} hours") : trn(n, "one:in {n} minute|other:in {n} minutes");
}

/** "Resets at 7:00 PM (in 3 hours)", or the server rule when it sent no reset time. */
export function resetText(resetsAt: string | null, now = Date.now(), locale: string | undefined = intlLocale()): string {
  const at = resetsAt ? new Date(resetsAt).getTime() : NaN;
  if (!Number.isFinite(at)) return tr("Resets every day at 00:00 UTC");
  let time: string;
  try { time = new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }); }
  catch { time = new Date(at).toISOString().slice(11, 16); }
  return trf("Resets at {time} ({relative})", { time, relative: relative(Math.max(0, at - now), locale) });
}

/** The card's words, or null when no daily allowance applies (an organization's credits, or no limit). */
export function allowanceView(u: PlanUsage | null | undefined, now = Date.now(), locale: string | undefined = intlLocale()): AllowanceView | null {
  if (!u || u.scope !== "plan" || u.fraction === null) return null;
  const fraction = Math.max(0, Math.min(1, Number.isFinite(u.fraction) ? u.fraction : 0));
  const leftPct = Math.max(0, Math.round((1 - fraction) * 100));
  const d = u.display;
  const money = (n: number) => allowanceMoney(n, d?.currency ?? "USD", locale);
  const headline = d
    ? (u.reached ? trf("All {limit} used for today", { limit: money(d.limit) }) : trf("{left} of {limit} left", { left: money(d.left), limit: money(d.limit) }))
    : (u.reached ? tr("Used up for today") : trf("{pct}% left", { pct: leftPct }));
  return {
    headline,
    reset: resetText(u.resetsAt, now, locale),
    used: d && !u.reached ? trf("{pct}% left · {used} used today", { pct: leftPct, used: money(d.used) }) : null,
    fraction, leftPct,
    tone: u.reached ? "danger" : fraction >= ALLOWANCE_WARN_AT ? "warn" : "accent",
    reached: u.reached,
    canUpgrade: !!u.upgradeTo,
  };
}
