"use client";
import { useState } from "react";
import type { PlanId } from "@/lib/plans";
import { cx } from "@/lib/cx";

export type PlanView = {
  id: PlanId;
  name: string;
  line: string;
  chip: string;
  features: string[];
  cta: string;
  note: string;
  href: string;
  featured: boolean;
  /** Formatted prices; null on the free plan. */
  monthly: string | null;
  yearly: string | null;
};

export type PlanStrings = {
  toggleLabel: string;
  monthly: string;
  yearly: string;
  yearlyBadge: string;
  free: string;
  forever: string;
  perMonth: string;
  perYear: string;
  orYearly: string;
  orMonthly: string;
  popular: string;
};

type Period = "month" | "year";

/** The monthly/yearly switch: a two-option radio group drawn as a segmented pill. */
function PeriodToggle({ value, onChange, s }: { value: Period; onChange: (p: Period) => void; s: PlanStrings }) {
  const opts: Array<[Period, string]> = [["month", s.monthly], ["year", s.yearly]];
  return (
    <div role="radiogroup" aria-label={s.toggleLabel} className="relative grid w-[336px] max-w-full grid-cols-2 rounded-full bg-mist p-1">
      <span
        aria-hidden
        className="absolute inset-y-1 start-1 w-[calc(50%-4px)] rounded-full bg-paper shadow-[0_1px_2px_rgb(11_11_16/0.08),0_4px_12px_-4px_rgb(11_11_16/0.16)] transition-transform duration-300 ease-[var(--ease-vixi)] dark:bg-[#3a3a44]"
        style={{ transform: value === "year" ? "translateX(100%)" : "none" }}
      />
      {opts.map(([p, label]) => (
        <button
          key={p}
          type="button"
          role="radio"
          aria-checked={value === p}
          onClick={() => onChange(p)}
          className={cx("relative z-[1] inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[14px] font-medium transition-colors", value === p ? "text-ink" : "text-muted hover:text-ink")}
        >
          {label}
          {p === "year" && <span className="text-success-text">{s.yearlyBadge}</span>}
        </button>
      ))}
    </div>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 16 16" className="mt-[3px] size-4 shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m3.5 8.4 2.9 2.9 6.1-6.6" />
    </svg>
  );
}

export function PlanCards({ plans, s }: { plans: PlanView[]; s: PlanStrings }) {
  const [period, setPeriod] = useState<Period>("month");
  return (
    <>
      <div className="flex justify-center">
        <PeriodToggle value={period} onChange={setPeriod} s={s} />
      </div>
      <ul className="mt-10 grid gap-5 lg:grid-cols-3">
        {plans.map((p) => {
          const price = period === "month" ? p.monthly : p.yearly;
          const other = period === "month" ? p.yearly : p.monthly;
          return (
            <li
              key={p.id}
              className={cx(
                "relative flex flex-col rounded-[28px] bg-paper p-7 sm:p-9 dark:bg-mist",
                p.featured ? "shadow-[inset_0_0_0_2px_var(--iris),0_24px_48px_-28px_rgb(91_79_245/0.45)]" : "shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--line)_90%,transparent)]",
              )}
            >
              <div className="flex items-center justify-between gap-3">
                <h2 className="font-display text-[24px] font-semibold leading-7 tracking-[-0.022em] text-ink">{p.name}</h2>
                {p.featured && <span className="rounded-full bg-fill px-3 py-1 text-[13px] font-medium text-fill-fg">{s.popular}</span>}
              </div>
              <p className="mt-2 text-[15px] leading-[22px] text-muted">{p.line}</p>
              <div className="mb-5 mt-6">
                <p className="flex items-baseline gap-1.5">
                  <span className="font-display text-[44px] font-semibold leading-[48px] tracking-[-0.04em] text-ink tabular-nums">{price ?? s.free}</span>
                  <span className="text-[14px] text-muted">{price ? (period === "month" ? s.perMonth : s.perYear) : s.forever}</span>
                </p>
                {other && <p className="mt-1 text-[13px] leading-[18px] text-muted">{(period === "month" ? s.orYearly : s.orMonthly).replace("{price}", other)}</p>}
              </div>
              <span className="lp-chip inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-medium text-ink">
                <span aria-hidden className="text-iris">✦</span>{p.chip}
              </span>
              <ul className="mt-6 grid gap-3 text-[15px] leading-[22px] text-ink">
                {p.features.map((f) => <li key={f} className="flex gap-2.5"><Check />{f}</li>)}
              </ul>
              <div className="mt-auto pt-9">
                <a href={p.href} className={cx("btn-pill w-full", p.featured ? "btn-pill-primary" : "btn-pill-secondary")}>{p.cta}</a>
                <p className="mt-3 text-center text-[13px] text-muted">{p.note}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
