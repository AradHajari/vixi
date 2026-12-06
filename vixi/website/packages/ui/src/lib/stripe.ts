"use client";
// Stripe.js is loaded only when a Stripe-mode payment flow actually needs it (`/pure`: importing the module does not
// inject the script), never in fake-processor mode, and only from js.stripe.com (allowed by the /app CSP).
import type { Stripe } from "@stripe/stripe-js";

let pending: { key: string; p: Promise<Stripe | null> } | null = null;

export function getStripe(publishableKey: string): Promise<Stripe | null> {
  if (!pending || pending.key !== publishableKey) {
    const p = import("@stripe/stripe-js/pure").then((m) => m.loadStripe(publishableKey)).catch((e) => { pending = null; throw e; });
    pending = { key: publishableKey, p };
  }
  return pending.p;
}

/** Payment Element appearance from our design tokens (theme-aware). */
export function stripeAppearance() {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string, d: string) => css.getPropertyValue(n).trim() || d;
  const light = document.documentElement.dataset.theme === "light";
  return {
    theme: light ? ("stripe" as const) : ("night" as const),
    variables: {
      colorPrimary: v("--accent", "#9d8cff"),
      colorBackground: v("--surface-2", light ? "#f1f2f6" : "#171b24"),
      colorText: v("--text", light ? "#14161c" : "#e8eaf0"),
      colorDanger: v("--danger", "#ff6b6b"),
      fontFamily: 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif',
      borderRadius: "12px",
      spacingUnit: "4px",
    },
  };
}
