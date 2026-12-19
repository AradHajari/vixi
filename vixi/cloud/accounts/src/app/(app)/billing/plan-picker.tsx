"use client";

import { useState } from "react";
import { Notice, Spinner } from "@/components/form-bits";
import type { BillingInterval, Plan, PlanId } from "@/lib/plans";

function cad(cents: number): string {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
}

function date(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric" });
}

async function post(path: string, body?: unknown): Promise<string> {
  const res = await fetch(path, {
    method: "POST",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { url?: string; message?: string };
  if (!res.ok || !data.url) throw new Error(data.message ?? "Billing is unavailable right now. Try again in a minute.");
  return data.url;
}

/** One line on where the paid plan stands: trial, ending, payment failed or renewing. */
function summaryText(
  plan: { status: string | null; renews: string | null; cancelAtPeriodEnd: boolean; trialEnd: string | null },
  storeName: string | null,
): string | null {
  if (plan.status === "trialing" && plan.trialEnd) return `Free trial until ${date(plan.trialEnd)}.`;
  if (plan.cancelAtPeriodEnd && plan.renews) return `Ends ${date(plan.renews)}. You'll move to Free then.`;
  if (plan.status === "past_due") {
    return storeName
      ? `Your last payment didn't go through. Update your payment method in ${storeName} to keep your plan.`
      : "Your last payment didn't go through. Update your card to keep your plan.";
  }
  return plan.renews ? `Renews ${date(plan.renews)}.` : null;
}

export function PlanPicker(props: {
  plans: Plan[];
  current: PlanId;
  status: string | null;
  renews: string | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: string | null;
  trialAvailable: boolean;
  billing: boolean;
  checkout: "success" | "cancel" | null;
  /** Shown inside the Vixi apps: no checkout, portal or purchase link (store rules). */
  inApp: boolean;
  /** The plan is billed by the App Store or Google Play and is managed there. */
  store: "apple" | "google" | null;
}) {
  const [interval, setInterval] = useState<BillingInterval>("month");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const paid = props.current !== "free";
  const storeName = props.store === "apple" ? "the App Store" : props.store === "google" ? "Google Play" : null;
  // Stripe actions only on the web, and only for a plan Stripe bills (or no plan yet).
  const stripeActions = !props.inApp && !props.store;

  const summary = <p className="muted text-[15px]">{summaryText(props, storeName)}</p>;

  if (props.inApp) {
    return (
      <div className="grid gap-8">
        <div className="card">
          <p className="font-medium text-[17px]">You&apos;re on {props.plans.find((p) => p.id === props.current)?.name}</p>
          {paid ? summary : null}
          {storeName ? <p className="muted text-[15px]">Billed through {storeName}. Manage it there.</p> : null}
        </div>
        {paid ? null : <p className="muted text-[15px] text-center">Plans are available in the Vixi app&apos;s settings.</p>}
      </div>
    );
  }

  const go = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setError(null);
    try {
      window.location.assign(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  };

  return (
    <div className="grid gap-8">
      {props.checkout === "success" ? <Notice kind="success">Thanks! Your plan is active. Vixi picks up the change in a moment.</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {!props.billing && stripeActions ? <Notice>Paid plans aren&apos;t available on this server yet.</Notice> : null}

      {paid ? (
        <div className="card flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-medium text-[17px]">You&apos;re on {props.plans.find((p) => p.id === props.current)?.name}</p>
            {summary}
            {storeName ? <p className="muted text-[15px]">Billed through {storeName}. Manage it there.</p> : null}
          </div>
          {stripeActions ? (
            <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => void go("portal", () => post("/api/billing/portal"))}>
              {busy === "portal" ? <Spinner /> : null} Manage billing
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex justify-center">
        <fieldset className="inline-flex rounded-full bg-mist p-1">
          <legend className="sr-only">Billing period</legend>
          {(["month", "year"] as const).map((i) => (
            <button
              key={i}
              type="button"
              aria-pressed={interval === i}
              onClick={() => setInterval(i)}
              className={`rounded-full px-5 py-2 text-[15px] transition-colors ${interval === i ? "bg-paper shadow font-medium" : "muted"}`}
            >
              {i === "month" ? "Monthly" : "Yearly · 2 months free"}
            </button>
          ))}
        </fieldset>
      </div>

      <div className="grid gap-5 md:grid-cols-3">
        {props.plans.map((p) => {
          const isCurrent = p.id === props.current;
          const price = p.priceCents[interval];
          return (
            <section key={p.id} className={`card flex flex-col ${p.id === "plus" ? "ring-2 ring-accent" : ""}`} aria-labelledby={`plan-${p.id}`}>
              <div className="flex items-baseline justify-between">
                <h2 id={`plan-${p.id}`} className="display text-[26px]">
                  {p.name}
                </h2>
                <span className="muted text-[14px]">{p.intelligence}</span>
              </div>
              <p className="mt-3">
                <span className="display text-[36px]">{cad(price)}</span>
                <span className="muted text-[15px]">{price ? (interval === "month" ? " / month" : " / year") : ""}</span>
              </p>
              <p className="muted text-[15px] mt-2 min-h-[3em]">{p.summary}</p>
              <ul className="grid gap-2 mt-5 mb-6 text-[15px]">
                {p.features.map((f) => (
                  <li key={f} className="flex gap-2">
                    <span aria-hidden="true" className="text-accent">
                      ✓
                    </span>
                    {f}
                  </li>
                ))}
              </ul>
              <div className="mt-auto">
                {isCurrent ? (
                  <p className="btn btn-ghost btn-block pointer-events-none" aria-disabled="true">
                    Your plan
                  </p>
                ) : !stripeActions ? null : p.id === "free" ? (
                  paid ? (
                    <button type="button" className="btn btn-secondary btn-block" disabled={busy !== null} onClick={() => void go("portal", () => post("/api/billing/portal"))}>
                      Switch to Free
                    </button>
                  ) : null
                ) : paid ? (
                  <button type="button" className="btn btn-secondary btn-block" disabled={busy !== null || !props.billing} onClick={() => void go("portal", () => post("/api/billing/portal"))}>
                    Switch to {p.name}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    disabled={busy !== null || !props.billing}
                    onClick={() => void go(p.id, () => post("/api/billing/checkout", { plan: p.id, interval }))}
                  >
                    {busy === p.id ? <Spinner /> : null}
                    {props.trialAvailable && p.trialDays ? `Try ${p.name} free for ${p.trialDays} days` : `Get ${p.name}`}
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <p className="muted text-[13px] text-center">
        The daily allowance resets every day. When it runs out, Vixi pauses until the next day or until you upgrade.
      </p>
    </div>
  );
}
