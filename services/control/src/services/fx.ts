// FX for spend caps across currencies (docs/PAYMENTS.md D5): Bank of Canada daily rates (CAD per 1 unit of a
// foreign currency), cached in Redis for 6 h. No rate → callers fail closed.
import { currencyExponent } from "@hermes/protocol";
import type { Ctx } from "../context";
import { HttpError } from "../lib/errors";
import { CHANNEL_PREFIX } from "../lib/events";

/** Per environment like every other key (staging and production share one Redis). */
export const FX_CACHE_KEY = `${CHANNEL_PREFIX}:fx:boc:v1`;
const CACHE_KEY = FX_CACHE_KEY;
const CACHE_TTL_S = 6 * 3600;

/** CAD per unit for each currency code, e.g. { USD: 1.37, EUR: 1.49, CAD: 1 }. */
export async function cadRates(ctx: Ctx): Promise<Record<string, number>> {
  const cached = await ctx.redis.get(CACHE_KEY).catch(() => null);
  if (cached) return JSON.parse(cached) as Record<string, number>;
  let body: { observations?: Array<Record<string, { v?: string } | string>> };
  try {
    const r = await ctx.fetch(ctx.env.FX_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`status ${r.status}`);
    body = await r.json() as typeof body;
  } catch (err) {
    ctx.log.warn({ err: String(err) }, "fx fetch failed");
    throw new HttpError(503, "upstream_error", "Exchange rates are unavailable right now, so a payment in another currency can't be checked against your caps. Try again shortly.");
  }
  const rates: Record<string, number> = { CAD: 1 };
  // Newest observation last; fill each currency from the most recent day that has it.
  for (const obs of body.observations ?? []) {
    for (const [k, v] of Object.entries(obs)) {
      const m = /^FX([A-Z]{3})CAD$/.exec(k);
      const val = typeof v === "object" && v ? Number(v.v) : NaN;
      if (m && Number.isFinite(val) && val > 0) rates[m[1]!] = val;
    }
  }
  await ctx.redis.set(CACHE_KEY, JSON.stringify(rates), "EX", CACHE_TTL_S).catch(() => undefined);
  return rates;
}

/** Converts minor units of `from` into minor units of `to`, rounding UP (caps are conservative). */
export async function convertForCap(ctx: Ctx, amountMinor: number, from: string, to: string): Promise<{ amountMinor: number; rate: number | null }> {
  if (from === to) return { amountMinor, rate: null };
  const rates = await cadRates(ctx);
  const a = rates[from]; const b = rates[to];
  if (!a || !b) throw new HttpError(400, "invalid", `Payments in ${from} can't be checked against caps in ${to} (no exchange rate).`);
  const rate = a / b;
  const major = amountMinor / 10 ** currencyExponent(from);
  return { amountMinor: Math.ceil(major * rate * 10 ** currencyExponent(to) - 1e-9), rate: Math.round(rate * 1e8) / 1e8 };
}
