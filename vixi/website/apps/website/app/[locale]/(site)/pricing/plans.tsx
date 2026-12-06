"use client";
import { useState } from "react";
import type { BillingInterval } from "@hermes/protocol";
import { IntervalToggle, PlanCards, usePlanCopy } from "@vixi/ui/components/plan-cards";

/** The three plans (prices from @hermes/protocol, copy from messages → plans) with the monthly/yearly toggle. */
export function PricingPlans() {
  const [interval, setPeriod] = useState<BillingInterval>("month");
  const { t } = usePlanCopy();
  return (
    <>
      <div className="flex max-w-full justify-center"><IntervalToggle value={interval} onChange={setPeriod} variant="site" /></div>
      <div className="mt-10">
        <PlanCards
          variant="site"
          interval={interval}
          action={(p) => p.id === "free"
            ? { label: t("ctaFree"), href: "/signup", testId: "cta-free", note: t("ctaFreeNote") }
            : { label: t("ctaTrial"), href: `/signup?plan=${p.id}&interval=${interval}`, primary: p.id === "plus", testId: `cta-${p.id}`, note: t("ctaTrialNote") }}
        />
      </div>
    </>
  );
}
