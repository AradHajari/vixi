// Duffel flight offer check & booked order verification for merchant_api payments (BE-24).
import {
  canonicalJson, fromMinor, ProposePayment, toMinor,
  type DuffelOfferSummary, type DuffelPassenger, type DuffelSlice, type MerchantApiParams, type PaymentRoute,
} from "@hermes/protocol";
import { and, eq, isNotNull } from "drizzle-orm";
import type { z } from "zod";
import type { Ctx } from "../context";
import { connections, mandates } from "../db/schema";
import { HttpError } from "../lib/errors";
import { writeAudit } from "./audit";

type Row = typeof mandates.$inferSelect;

export const DUFFEL_API = "https://api.duffel.com";
const DUFFEL_ORDER_SKEW_MS = 60_000;
const routesOf = (r: Row) => (r.routes as PaymentRoute[] | null) ?? [];
const notVerified = (m: string) => new HttpError(422, "not_verified", m);
const overMandate = () => new HttpError(403, "over_mandate", "The final price is higher than what the user approved. Cancel this payment and request a new one.");

/** The user's Duffel connection (vault item holding their access token), if connected. */
export async function duffelConnection(ctx: Ctx, userId: string) {
  const [c] = await ctx.db.select().from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.connectionId, "duffel"), eq(connections.state, "connected"), isNotNull(connections.vaultItemId)));
  return c ?? null;
}

export const DUFFEL_UNAVAILABLE = "Connect Duffel in Vixi AI → Connections to pay from your Duffel balance.";

/** The user's Duffel access token from the vault (the read is audited); null when there is none. */
async function duffelToken(ctx: Ctx, userId: string, meta: Record<string, unknown>): Promise<string | null> {
  const conn = await duffelConnection(ctx, userId);
  if (!conn?.vaultItemId) return null;
  const item = await ctx.vault.get(userId, conn.vaultItemId, { kinds: ["user"], touch: true });
  await writeAudit(ctx.db, { userId, actor: "system:duffel_verify", action: "vault.read", target: conn.vaultItemId, meta: { service: item.service, ...meta } });
  const token = ["access_token", "api_key", "token"].map((k) => item.values[k]).find((v) => typeof v === "string" && v.length > 0);
  return (token as string | undefined) ?? null;
}

/** GET on the Duffel API with the user's token; null when Duffel couldn't be reached. */
async function duffelGet(ctx: Ctx, token: string, path: string): Promise<Response | null> {
  try {
    return await ctx.fetch(`${DUFFEL_API}${path}`, {
      headers: { authorization: `Bearer ${token}`, "duffel-version": "v2", accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return null;
  }
}

const CODE_RE = /^[A-Z0-9]{2,4}$/;
const LOCAL_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const FLIGHT_NO_RE = /^[A-Z0-9]{1,6}$/;

/** Duffel offer/order `slices` → the flights we bind (null when anything is missing or malformed). */
function duffelSlices(raw: unknown): DuffelSlice[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) return null;
  const code = (x: unknown) => { const v = (x as { iata_code?: unknown } | null)?.iata_code; return typeof v === "string" ? v.trim().toUpperCase() : ""; };
  const str = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  const out: DuffelSlice[] = [];
  for (const sl of raw as Array<Record<string, unknown>>) {
    const segs = sl?.segments;
    if (!Array.isArray(segs) || segs.length < 1 || segs.length > 8) return null;
    const segments = (segs as Array<Record<string, unknown>>).map((g) => ({
      origin: code(g?.origin), destination: code(g?.destination), departingAt: str(g?.departing_at), arrivingAt: str(g?.arriving_at),
      carrier: code(g?.marketing_carrier), flightNumber: str(g?.marketing_carrier_flight_number).toUpperCase(),
    }));
    if (segments.some((g) => !CODE_RE.test(g.origin) || !CODE_RE.test(g.destination) || !CODE_RE.test(g.carrier) || !FLIGHT_NO_RE.test(g.flightNumber)
      || !LOCAL_TIME_RE.test(g.departingAt) || !LOCAL_TIME_RE.test(g.arrivingAt))) return null;
    const slice = { origin: code(sl.origin), destination: code(sl.destination), segments };
    if (!CODE_RE.test(slice.origin) || !CODE_RE.test(slice.destination)) return null;
    out.push(slice);
  }
  return out;
}

/** What must be identical between the approved offer and the booked order (arrival times are display only). */
const flightKey = (sl: DuffelSlice[]) => canonicalJson(sl.map((x) => ({
  o: x.origin, d: x.destination, s: x.segments.map((g) => ({ o: g.origin, d: g.destination, t: g.departingAt.slice(0, 16), c: g.carrier, n: g.flightNumber })),
})));
const normName = (v: unknown) => (typeof v === "string" ? v.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() : "");
/** Order-independent passenger identity: names (case/whitespace-insensitive) + date of birth. */
const passengerKey = (ps: Array<{ givenName: unknown; familyName: unknown; bornOn: unknown }>) =>
  ps.map((x) => `${normName(x.givenName)}|${normName(x.familyName)}|${typeof x.bornOn === "string" ? x.bornOn.trim() : ""}`).sort().join("\n");

/** Checks the proposed Duffel offer with the user's own token at proposal and records what Duffel says it is.
 *  Temporary trouble (not connected, Duffel down, token refused) makes the route unavailable; an offer that
 *  doesn't match the request (gone, expired, other currency, dearer, other passenger count) refuses the proposal. */
export async function checkDuffelOffer(ctx: Ctx, userId: string, body: Omit<z.infer<typeof ProposePayment>, "auto">): Promise<{ reason: string | null; offer: DuffelOfferSummary | null }> {
  const rt = body.routes.merchantApi!;
  const token = await duffelToken(ctx, userId, { offer: rt.reference });
  if (!token) return { reason: DUFFEL_UNAVAILABLE, offer: null };
  const res = await duffelGet(ctx, token, `/air/offers/${encodeURIComponent(rt.reference)}`);
  if (!res || res.status >= 500 || res.status === 429) return { reason: "Duffel couldn't be reached to check the flight offer. Ask Vixi to try again shortly.", offer: null };
  if (res.status === 401 || res.status === 403) return { reason: "Duffel refused your access token. Reconnect Duffel in Vixi AI → Connections.", offer: null };
  const bad = (m: string) => notVerified(`${m} Search again and request the payment for a current offer.`);
  if (res.status === 404 || res.status === 410) throw bad("Duffel has no such offer on the user's account (it may have expired).");
  if (!res.ok) throw bad(`Duffel answered ${res.status} for that offer.`);
  const data = ((await res.json().catch(() => ({}))) as { data?: Record<string, unknown> }).data ?? {};
  if (data.id !== rt.reference) throw bad("Duffel returned a different offer.");
  const cur = typeof data.total_currency === "string" ? data.total_currency.toUpperCase() : "";
  if (cur !== body.currency) throw bad(`The Duffel offer is in ${cur || "another currency"}, not ${body.currency}.`);
  let total: number;
  try { total = toMinor(String(data.total_amount ?? ""), cur); } catch { throw bad("The Duffel offer has no readable total."); }
  if (total > body.amountMinor) throw bad(`The Duffel offer costs ${fromMinor(total, cur)} ${cur}, more than the ${fromMinor(body.amountMinor, cur)} ${cur} requested.`);
  const exp = Date.parse(String(data.expires_at ?? ""));
  if (Number.isFinite(exp) && exp <= ctx.clock.now()) throw bad("The Duffel offer has expired.");
  const pax = Array.isArray(data.passengers) ? data.passengers.length : -1;
  if (pax !== rt.passengers.length) throw bad(`The Duffel offer is for ${pax < 0 ? "an unknown number of" : pax} passenger(s), but ${rt.passengers.length} were given.`);
  const slices = duffelSlices(data.slices);
  if (!slices) throw bad("The Duffel offer has no readable flights.");
  return { reason: null, offer: { totalMinor: total, currency: cur, slices } };
}

export const duffelBound = (p: MerchantApiParams | undefined): p is MerchantApiParams & { offer: DuffelOfferSummary; passengers: DuffelPassenger[] } =>
  !!p && Array.isArray(p.passengers) && p.passengers.length > 0 && !!p.offer && Array.isArray(p.offer.slices) && p.offer.slices.length > 0;

/** Checks the Duffel order with the user's own Duffel token against what was approved (passengers, flights, currency,
 *  total, creation time); returns the verified total (minor units). */
export async function verifyDuffelOrder(ctx: Ctx, r: Row, reference: string | null, actor: string, integrityAlert: (ctx: Ctx, r: Row, field: string, message?: string) => Promise<void>): Promise<number> {
  if (!reference || !/^ord_[A-Za-z0-9]{10,64}$/.test(reference)) throw notVerified("That isn't a Duffel order id (ord_…).");
  const approved = routesOf(r).find((x) => x.kind === "merchant_api")?.params as MerchantApiParams | undefined;
  const conn = await duffelConnection(ctx, r.userId);
  if (!conn?.vaultItemId) throw notVerified("The Duffel connection is missing, so the order can't be verified. Reconnect Duffel in Vixi AI → Connections.");
  const token = await duffelToken(ctx, r.userId, { payment: r.id });
  if (!token) throw notVerified("The Duffel connection has no access token. Reconnect Duffel in Vixi AI → Connections.");
  const res = await duffelGet(ctx, token, `/air/orders/${encodeURIComponent(reference)}`);
  if (!res) throw new HttpError(502, "verification_unavailable", "Duffel couldn't be reached to verify the order. Try complete again shortly.");
  if (res.status >= 500 || res.status === 429) throw new HttpError(502, "verification_unavailable", "Duffel couldn't verify the order right now. Try complete again shortly.");
  if (res.status === 401 || res.status === 403) throw notVerified("Duffel refused the user's access token. Ask the user to reconnect Duffel.");
  if (res.status === 404) throw notVerified("Duffel has no such order on the user's account.");
  if (!res.ok) throw notVerified(`Duffel answered ${res.status} for that order.`);
  const data = ((await res.json().catch(() => ({}))) as { data?: Record<string, unknown> }).data ?? {};
  const fail = async (field: string, m: string, alert = false) => {
    await writeAudit(ctx.db, { userId: r.userId, actor, action: "payment.complete_refused", target: r.id, meta: { route: "merchant_api", field } });
    if (alert) await integrityAlert(ctx, r, `duffel order ${field}`);
    return notVerified(m);
  };
  if (!duffelBound(approved)) throw await fail("approval", "This payment was approved before flights and passengers were bound to it, so the order can't be verified. Cancel it and request a new one.");
  if (data.id !== reference) throw await fail("id", "Duffel returned a different order.");
  const cur = typeof data.total_currency === "string" ? data.total_currency.toUpperCase() : "";
  if (cur !== r.currency) throw await fail("currency", `The Duffel order is in ${cur || "another currency"}, not ${r.currency}.`);
  let total: number;
  try { total = toMinor(String(data.total_amount ?? ""), cur); } catch { throw await fail("amount", "The Duffel order has no readable total."); }
  const created = Date.parse(String(data.created_at ?? ""));
  if (!Number.isFinite(created) || !r.signedAt || created < r.signedAt.getTime() - DUFFEL_ORDER_SKEW_MS) {
    throw await fail("created_at", "That Duffel order was created before the user approved this payment.");
  }
  // Exactly the approved people on exactly the approved flights.
  const orderPax = Array.isArray(data.passengers) ? (data.passengers as Array<Record<string, unknown>>).map((x) => ({ givenName: x?.given_name, familyName: x?.family_name, bornOn: x?.born_on })) : [];
  if (orderPax.length !== approved.passengers.length || passengerKey(orderPax) !== passengerKey(approved.passengers)) {
    throw await fail("passengers", "The Duffel order's passengers don't match the ones the user approved.", true);
  }
  const slices = duffelSlices(data.slices);
  if (!slices || flightKey(slices) !== flightKey(approved.offer.slices)) {
    throw await fail("slices", "The Duffel order's flights don't match the offer the user approved.", true);
  }
  if (total > r.amountMinor) {
    await writeAudit(ctx.db, { userId: r.userId, actor, action: "payment.complete_refused", target: r.id, meta: { route: "merchant_api", field: "amount", amountMinor: total, approvedMinor: r.amountMinor } });
    await integrityAlert(ctx, r, "duffel order total", "is higher than the approved amount");
    throw overMandate();
  }
  return total;
}
