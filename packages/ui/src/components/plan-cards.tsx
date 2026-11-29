"use client";
// Plan cards + monthly/yearly toggle, shared by the pricing page (variant "site", brand styling) and the in-app plan
// picker (docs/BILLING.md). Prices and plan ids come from @hermes/protocol (the billing code); the copy (tagline,
// intelligence, features) from messages → plans.items.<id>, so the site can show it in every locale.
// Plans are described by intelligence level and features only — never model names or usage limits.
import Link from "../platform/router";
import type { ReactNode } from "react";
import { formatPlanPrice, PUBLIC_PLANS, yearlySavingMinor, type BillingInterval, type PlanId, type PlanInfo } from "@hermes/protocol";
import LocaleLink from "./i18n/link";
import { useT } from "./i18n/provider";
import { cx } from "./ui";

type Variant = "app" | "site";
type PlanCopy = { tagline: string; intelligence: string; features: string[] };

export function usePlanCopy() {
  const t = useT("plans");
  return { t, copy: (id: PlanId) => t.raw<PlanCopy>(`items.${id}`) };
}

export function IntervalToggle({ value, onChange, variant = "app" }: { value: BillingInterval; onChange: (v: BillingInterval) => void; variant?: Variant }) {
  const { t } = usePlanCopy();
  const site = variant === "site";
  return (
    <div role="radiogroup" aria-label={t("interval.aria")} className={cx("gap-1 p-1", site ? "grid w-full max-w-[340px] grid-cols-[minmax(0,1fr)_auto] rounded-full bg-mist" : "inline-grid grid-cols-2 rounded-xl bg-surface-2")}>
      {(["month", "year"] as const).map((i) => (
        <button
          key={i} type="button" role="radio" aria-checked={value === i} onClick={() => onChange(i)} data-testid={`interval-${i}`}
          className={cx(
            "px-4 py-1.5 text-sm font-medium transition-[background-color,color,box-shadow] duration-200 ease-out",
            // Site: same 44 px segment, 340 px width and selected look as the Personal / For teams tabs above (pricing/tabs.tsx), so the two read as one pair.
            site ? "inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full px-4 text-center" : "min-h-11 rounded-lg",
            value === i ? (site ? "bg-paper text-ink shadow-sm" : "bg-surface text-text shadow-sm") : (site ? "text-muted hover:text-ink" : "text-muted hover:text-text"),
          )}
        >
          {i === "month" ? t("interval.month") : <>{t("interval.year")} <span className={cx("ms-1 text-fs-13", site ? "text-success-text" : "text-success")}>{t("interval.yearSave")}</span></>}
        </button>
      ))}
    </div>
  );
}

export function PlanPrice({ plan, interval, variant = "app" }: { plan: PlanInfo; interval: BillingInterval; variant?: Variant }) {
  const { t } = usePlanCopy();
  const big = variant === "site" ? "font-display text-[44px] font-semibold leading-none tracking-[-0.04em] text-ink" : "text-4xl font-semibold tracking-tight";
  if (plan.id === "free") {
    return <p className="mt-4"><span className={big}>{t("freePrice")}</span> <span className="text-sm text-muted">{t("freeNote")}</span></p>;
  }
  const amount = plan.prices[interval];
  return (
    <div className="mt-4">
      <p>
        <span className={big} data-testid={`price-${plan.id}`}>{formatPlanPrice(amount)}</span>{" "}
        <span className="text-sm text-muted">{interval === "month" ? t("perMonth") : t("perYear")}</span>
      </p>
      <p className="mt-1 text-fs-13 text-muted">
        {interval === "year"
          ? t("yearlyNote", { monthly: formatPlanPrice(Math.round(amount / 12)), saving: formatPlanPrice(yearlySavingMinor(plan.id)) })
          : t("monthlyNote", { yearly: formatPlanPrice(plan.prices.year) })}
      </p>
    </div>
  );
}

export interface PlanAction { label: string; href?: string; onClick?: () => void; primary?: boolean; disabled?: boolean; testId?: string; note?: ReactNode; current?: boolean }

export function PlanCards({ interval, current, action, plans = PUBLIC_PLANS, variant = "app" }: {
  interval: BillingInterval;
  /** The user's plan (in the app): highlighted as "Current plan". */
  current?: PlanId | null;
  action: (p: PlanInfo) => PlanAction | null;
  plans?: readonly PlanInfo[];
  variant?: Variant;
}) {
  const { t, copy } = usePlanCopy();
  const bt = useT("app.billing.plan"); // the app's dictionary; the marketing site never shows a current plan
  const currentLabel = bt.has("current") ? bt("current") : "Current plan";
  const site = variant === "site";
  return (
    <div className={cx("grid lg:grid-cols-3", site ? "gap-5" : "gap-4")}>
      {plans.map((p) => {
        const a = action(p);
        const c = copy(p.id);
        const featured = p.id === "plus" && !current;
        const isCurrent = current === p.id;
        const btn = site
          ? cx("btn-pill mt-8 w-full", a?.primary ? "btn-pill-primary" : "btn-pill-secondary")
          : cx("btn mt-8", a?.primary ? "btn-primary" : "btn-secondary");
        return (
          <section key={p.id} aria-label={t("aria", { name: p.name })} data-testid={`plan-${p.id}`}
            className={site
              ? cx("relative flex flex-col rounded-[32px] bg-paper p-8 ring-1 sm:p-9", featured ? "ring-2 ring-iris shadow-[var(--shadow)]" : "ring-line")
              : cx("card relative flex flex-col p-6", (featured || isCurrent) && "border-accent/60 ring-1 ring-accent/30")}>
            <div className="flex items-center justify-between gap-2">
              <h2 className={site ? "font-display text-fs-24 font-semibold tracking-[-0.022em] text-ink" : "text-lg font-semibold"}>{p.name}</h2>
              {isCurrent ? (
                <span className="app-current" data-testid={a?.current && !a.onClick ? a.testId : undefined} aria-current="true">
                  <svg viewBox="0 0 20 20" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 10.4 3.2 3 6.8-7" /></svg>{currentLabel}
                </span>
              ) : featured ? <span className={site ? "rounded-full bg-fill px-3 py-1 text-fs-13 font-semibold text-paper" : "badge border border-accent/40 bg-accent-soft text-accent"}>{t("popular")}</span> : null}
            </div>
            <p className={cx("mt-1 text-muted", site ? "text-fs-15" : "text-sm")}>{c.tagline}</p>
            <PlanPrice plan={p} interval={interval} variant={variant} />
            <p className={cx("mt-4 inline-flex w-fit items-center gap-1.5 px-2.5 py-1 text-fs-13 font-medium", site ? "rounded-full bg-mist text-ink" : "rounded-lg bg-surface-2")} data-testid={`intelligence-${p.id}`}>
              <span aria-hidden className={site ? "text-iris" : "text-accent"}>✦</span>{t("intelligence", { level: c.intelligence })}
            </p>
            <ul className={cx("mt-5 flex-1 text-sm", site ? "space-y-3 text-fs-15" : "space-y-2.5")}>
              {c.features.map((f) => (
                <li key={f} className="flex gap-2">
                  {site
                    ? <svg viewBox="0 0 20 20" className="mt-[2px] size-[17px] shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 10.4 3.2 3 6.8-7" /></svg>
                    : <span aria-hidden className="text-success">✓</span>}
                  <span className={site ? "text-ink" : "text-muted"}>{f}</span>
                </li>
              ))}
            </ul>
            {a?.current && !a.onClick ? null : a && (a.href
              ? (site
                ? <LocaleLink href={a.href} className={btn} data-testid={a.testId}>{a.label}</LocaleLink>
                : <Link href={a.href} className={btn} data-testid={a.testId}>{a.label}</Link>)
              : <button type="button" className={btn} onClick={a.onClick} disabled={a.disabled} data-testid={a.testId}>{a.label}</button>)}
            {a?.note && <p className={cx("mt-2 text-center text-fs-13", site ? "text-faint-text" : "text-faint-text")}>{a.note}</p>}
          </section>
        );
      })}
    </div>
  );
}
