import { handler, json, requireUser } from "@/lib/api";
import { currentEntitlement } from "@/lib/instances";
import { hasTeamPlan } from "@/lib/orgs";
import { ensureAccountToken, STORE_PRODUCTS, storeEnabled } from "@/lib/store/subscriptions";

export const dynamic = "force-dynamic";

/** In-app purchase state for the mobile apps (CONTRACT.md "In-app purchases"). */
export const GET = handler(async (req: Request) => {
  const u = await requireUser(req);
  const [accountToken, ent, team] = await Promise.all([ensureAccountToken(u.id), currentEntitlement(u.id), hasTeamPlan(u.id)]);
  return json({
    apple: storeEnabled("apple"),
    google: storeEnabled("google"),
    accountToken,
    products: STORE_PRODUCTS.map(({ id, plan, interval }) => ({ id, plan, interval })),
    // An organization's Team plan outranks the user's own; the organization pays for it.
    ...(team
      ? { plan: "team", billedBy: "team", status: "active", renews: null }
      : { plan: ent.plan, billedBy: ent.billedBy, status: ent.status, renews: ent.renews?.toISOString() ?? null }),
  });
});
