"use client";
// App-wide plan notices: "your free trial ends in N days" (last 3 days, docs/BILLING.md) and "payment failed".
import Link from "../../platform/router";
import { usePathname } from "../../platform/router";
import { useEffect, useState } from "react";
import { formatPlanPrice, planDef, trialDaysLeft, trialEndingSoon } from "@hermes/protocol";
import { useLocale, useT } from "../i18n/provider";
import { useAppAccount } from "./app-root";
import { Icon } from "./icons";

const DISMISS_KEY = "hermes.billing.trialBannerDismissed";

export function formatDay(iso: string | null | undefined, locale?: string): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
}

export function BillingBanner() {
  const t = useT("app.billingBanner");
  const locale = useLocale();
  const { billing } = useAppAccount();
  const path = usePathname();
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => { try { setDismissed(sessionStorage.getItem(DISMISS_KEY)); } catch { /* storage blocked */ } }, []);
  // Opens its own height on the next frame, so the page below slides down instead of jumping.
  const [open, setOpen] = useState(false);
  const show = !!billing && !path?.startsWith("/app/billing") && (billing.status === "past_due" || (trialEndingSoon(billing) && dismissed !== billing.trialEndsAt));
  useEffect(() => {
    if (!show) { setOpen(false); return; }
    const r = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(r);
  }, [show]);
  if (!billing || path?.startsWith("/app/billing")) return null;

  if (billing.status === "past_due") {
    return (
      <div className="vx-collapse flex-none" data-open={open}><div><div role="status" data-testid="billing-past-due" className="banner banner-danger mx-3 mt-2">
        <Icon name="card" className="size-4" />
        <span className="banner-text">
          {billing.pastDue?.endsAt
            ? t("pastDueBy", { plan: planDef(billing.plan).name, date: formatDay(billing.pastDue.endsAt, locale) })
            : t("pastDue", { plan: planDef(billing.plan).name })}
        </span>
        <Link href="/app/billing" className="btn btn-primary btn-sm">{t("updateCard")}</Link>
      </div></div></div>
    );
  }
  if (trialEndingSoon(billing) && dismissed !== billing.trialEndsAt) {
    const days = trialDaysLeft(billing) ?? 0;
    const charge = billing.nextCharge;
    return (
      <div className="vx-collapse flex-none" data-open={open}><div><div role="status" data-testid="trial-ending" className="banner mx-3 mt-2">
        <Icon name="clock" className="size-4" />
        <span className="banner-text">
          {charge
            ? t("trialEndsCharge", { plan: planDef(billing.plan).name, days, price: formatPlanPrice(charge.amountMinor, charge.currency), date: formatDay(charge.at, locale) })
            : t("trialEnds", { plan: planDef(billing.plan).name, days })}
        </span>
        <Link href="/app/billing" className="btn btn-secondary btn-sm">{t("managePlan")}</Link>
        <button type="button" className="icon-btn icon-btn-sm" aria-label={t("dismiss")} title={t("dismiss")} onClick={() => {
          setDismissed(billing.trialEndsAt);
          try { sessionStorage.setItem(DISMISS_KEY, billing.trialEndsAt ?? ""); } catch { /* ignore */ }
        }}><Icon name="x" className="size-4" /></button>
      </div></div></div>
    );
  }
  return null;
}
