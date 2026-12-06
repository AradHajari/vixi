import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { AppShell } from "@/components/shells";
import { getDb } from "@/db";
import { billingCustomer } from "@/db/schema/app";
import { isInApp } from "@/lib/in-app";
import { currentEntitlement } from "@/lib/instances";
import { PLANS } from "@/lib/plans";
import { requireSession } from "@/lib/session";
import { activeSubscription } from "@/lib/stripe/billing";
import { billingEnabled } from "@/lib/stripe/client";
import { eq } from "drizzle-orm";
import { Notice } from "@/components/form-bits";
import { hasTeamPlan, membershipOf } from "@/lib/orgs";
import { PlanPicker } from "./plan-picker";

export const metadata: Metadata = { title: "Plan & billing" };
export const dynamic = "force-dynamic";

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const session = await requireSession("/billing");
  const { checkout } = await searchParams;
  const [sub, ent, customer, membership, team, h, c] = await Promise.all([
    activeSubscription(session.user.id),
    currentEntitlement(session.user.id),
    getDb().select().from(billingCustomer).where(eq(billingCustomer.userId, session.user.id)).limit(1),
    membershipOf(session.user.id),
    hasTeamPlan(session.user.id),
    headers(),
    cookies(),
  ]);
  const inApp = isInApp(h, c);
  const store = ent.billedBy === "apple" || ent.billedBy === "google" ? ent.billedBy : null;
  const trialAvailable = !customer[0]?.trialUsedAt;
  return (
    <AppShell active="/billing">
      <h1 className="display text-[40px]">Plan &amp; billing</h1>
      {inApp ? null : <p className="muted text-[17px] mt-2 mb-10">Prices in Canadian dollars. Change or cancel any time.</p>}
      {team && membership ? (
        <div className={inApp ? "mt-10 mb-8" : "mb-8"}>
          <Notice kind="success">
            {membership.orgName} gives you the Team plan.{ent.plan !== "free" ? " Your own plan isn't needed while you're on it; you can cancel it below." : ""}
          </Notice>
        </div>
      ) : null}
      <div className={inApp && !(team && membership) ? "mt-10" : undefined}>
        <PlanPicker
          plans={Object.values(PLANS).filter((p) => p.id !== "team")}
          current={ent.plan}
          status={ent.status}
          renews={(ent.renews ?? ent.endsAt)?.toISOString() ?? null}
          cancelAtPeriodEnd={ent.plan !== "free" && !ent.renews && ent.status !== "past_due"}
          trialEnd={(ent.billedBy === "stripe" ? sub?.trialEnd : ent.status === "trialing" ? ent.endsAt : null)?.toISOString() ?? null}
          trialAvailable={trialAvailable}
          billing={billingEnabled()}
          checkout={checkout === "success" ? "success" : checkout === "cancel" ? "cancel" : null}
          inApp={inApp}
          store={store}
        />
      </div>
    </AppShell>
  );
}
