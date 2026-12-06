/**
 * Vixi AI for Work (the teams / enterprise plans), shared by /teams and /pricing.
 * The pilot CTAs go to sign-up with the work intent; after sign-up (or sign-in) the web app opens the company
 * onboarding wizard with that plan, and its seat checkout uses it (lib/work-intent.ts). Change the links here only.
 */
export type WorkTier = "team" | "business";

/** /signup?plan=work[&tier=…][&interval=…]: the pilot CTA, optionally for one plan. */
export function workSignupHref(tier?: WorkTier, interval?: "month" | "year"): string {
  const q = new URLSearchParams({ plan: "work" });
  if (tier) q.set("tier", tier);
  if (interval) q.set("interval", interval);
  return `/signup?${q.toString()}`;
}

export const WORK_PILOT_HREF = workSignupHref();

/** Trust center contacts. Both mailboxes must exist before /trust goes live (see the ENT-E4.3 report). Sales lives in the
 *  shared UI package so the app's plan locks use the same address. */
export { mailto, SALES_EMAIL } from "@vixi/ui/lib/sales";
export const SECURITY_EMAIL = "security@tavix.dev";
