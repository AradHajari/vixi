// What GET /v1/billing says on a server that bills nobody.
import { type Billing, freeBilling } from "@hermes/protocol";
import type { Ctx } from "../context";
import { entitlement } from "./plan";

export async function openBillingView(ctx: Ctx, userId: string): Promise<Billing> {
  const ent = await entitlement(ctx.db, userId, ctx.clock.now());
  return ent.plan === "free" ? freeBilling(false) : { ...freeBilling(false), plan: ent.plan, status: "active", complimentary: ent.complimentary };
}
