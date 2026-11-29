// App Store policy decisions in one pure place (docs/handoffs/appstore-readiness.md). Everything here is testable without a device.

/** Terms and Privacy live on the website; the app only links to them. */
export const TERMS_URL = "https://tavix.dev/terms";
export const PRIVACY_URL = "https://tavix.dev/privacy";
/** Vixi AI for schools contact page (a contact form, not a purchase): where 403 schools_only points. */
export const SCHOOLS_URL = "https://tavix.dev/for/schools";
/** Minimum age, the same sentence as the Terms and the Privacy Policy. */
export const MIN_AGE = 16;

/**
 * Guideline 3.1.1: plans unlock features in the app (digital goods), so on iOS they are sold with In-App Purchase
 * (StoreKit 2) and on Android with Google Play Billing (lib/iap.ts); the web build sells through Stripe. A plan bought on
 * the web before is honoured in the app (guideline 3.1.3(b), multiplatform services) but the iOS app never points to the
 * web to buy one. Agent purchases (Payment methods screen) are real-world goods and services: allowed, kept everywhere.
 */
export const canSellPlansInApp = (_os: string): boolean => true;

/**
 * Server-provided errors can carry copy that sends the user to the website to buy ("Upgrade at tavix.dev", "Costs $20 at
 * checkout"). Plan and upgrade wording is fine now (plans are sold in the app), but on iOS (guideline 3.1.1/3.1.3) each
 * sentence that tells the user to buy/pay/manage on the website, or quotes a web price or checkout, is dropped; the rest
 * stays. If nothing is left, a neutral line replaces it. Other platforms pass through.
 */
const STEER_RE = /\b(?:buy|purchase|pay|manage|upgrade|subscribe|visit)\b[^.!?]*\b(?:tavix\.dev|website|on the web)\b|\b(?:tavix\.dev|website)\b[^.!?]*\b(?:buy|purchase|pay|manage|upgrade|subscribe)\b/i;
const WEB_PRICE_RE = /(?:[$€£]|\bCA\$|\b(?:CAD|USD|EUR)\s?)\s?\d|checkout|https?:\/\/\S*(?:pricing|billing|checkout)/i;
const PLAN_RE = /\bplans?\b|upgrad|\bpro\b|\bplus\b|trial|subscri/i;
const isSteer = (sentence: string) => STEER_RE.test(sentence) || WEB_PRICE_RE.test(sentence);
export function sanitizeServerCopy(text: string, os: string, _code?: string): string {
  if (os !== "ios") return text;
  const sentences = text.split(/(?<=[.!?])\s+/);
  const steer = sentences.filter(isSteer);
  if (!steer.length) return text;
  const kept = sentences.filter((x) => !isSteer(x)).join(" ").trim();
  if (kept) return kept;
  return steer.some((x) => PLAN_RE.test(x)) ? "This isn't available on your plan." : "This isn't available right now.";
}

/** Shake-to-report is opt-in: the accelerometer is not read until the user turns it on in Settings. */
export const SHAKE_DEFAULT_ON = false;

/** Shown under sign-in and create-account. The two links are rendered from `legalLinks`. */
export const CONSENT_TEXT = `By continuing you agree to the Terms and the Privacy Policy, and you confirm you are ${MIN_AGE} or older. Vixi AI sends what you ask it to do, including relevant parts of your chats, files and connected apps, to AI providers that process it for you (Anthropic through AWS). Details are in the Privacy Policy.`;
export const legalLinks = [
  { id: "terms", label: "Terms", url: TERMS_URL },
  { id: "privacy", label: "Privacy Policy", url: PRIVACY_URL },
] as const;

/**
 * Settings plan row subtitle. iOS never shows the server's next-charge amount: it is the web (Stripe) price, and a store
 * plan's price is the store's own.
 */
export function planRowSubtitle(os: string, p: { intelligence: string; plan: string; nextChargeText?: string | null }): string {
  const base = `${p.intelligence} intelligence`;
  if (p.plan === "free") return `${base} · Upgrade`;
  return os !== "ios" && p.nextChargeText ? `${base} · next charge ${p.nextChargeText}` : base;
}
