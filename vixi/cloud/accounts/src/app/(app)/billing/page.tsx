import type { Metadata } from "next";
import { AppShell } from "@/components/shells";
import { getDb } from "@/db";
import { billingCustomer } from "@/db/schema/app";
import { PLANS } from "@/lib/plans";
import { requireSession } from "@/lib/session";
import { activeSubscription } from "@/lib/stripe/billing";
import { billingEnabled } from "@/lib/stripe/client";
import { eq } from "drizzle-orm";
import { PlanPicker } from "./plan-picker";

export const metadata: Metadata = { title: "Plan & billing" };
export const dynamic = "force-dynamic";

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ checkout?: string }> }) {
  const session = await requireSession("/billing");
  const { checkout } = await searchParams;
  const [sub, customer] = await Promise.all([
    activeSubscription(session.user.id),
    getDb().select().from(billingCustomer).where(eq(billingCustomer.userId, session.user.id)).limit(1),
  ]);
  const current = sub && (sub.plan === "plus" || sub.plan === "pro") ? sub.plan : "free";
  const trialAvailable = !customer[0]?.trialUsedAt;
  return (
    <AppShell active="/billing">
      <h1 className="display text-[40px]">Plan &amp; billing</h1>
      <p className="muted text-[17px] mt-2 mb-10">Prices in Canadian dollars. Change or cancel any time.</p>
      <PlanPicker
        plans={Object.values(PLANS)}
        current={current}
        status={sub?.status ?? null}
        renews={sub?.currentPeriodEnd ? sub.currentPeriodEnd.toISOString() : null}
        cancelAtPeriodEnd={Boolean(sub?.cancelAtPeriodEnd)}
        trialEnd={sub?.trialEnd ? sub.trialEnd.toISOString() : null}
        trialAvailable={trialAvailable}
        billing={billingEnabled()}
        checkout={checkout === "success" ? "success" : checkout === "cancel" ? "cancel" : null}
      />
    </AppShell>
  );
}
