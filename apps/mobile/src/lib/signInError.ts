// What the sign-in screen says for an error. `update` shows an "Update Vixi AI" button (client_update_required, HTTP 426: this
// app version cannot bind its sign-in to its device key, which the server now requires).
// Same rules as packages/ui/src/lib/auth-errors.ts (web, desktop and the Capacitor app), in this screen's English copy.
import { CLIENT_UPDATE_MESSAGE, HermesApiError, invalidFields, isClientUpdateMessage, isClientUpdateRequired } from "@hermes/client";

export const UPDATE_URL = "https://tavix.dev/install";

export const EMAIL_INVALID = "Enter a full email address, like name@example.com.";
const CHECK_FIELDS = "Check what you entered and try again.";

/**
 * A 400 `invalid` in plain words: the first rejected field in form order (never the "email: Invalid email" schema text).
 * A hand-written reason with no field ("This email address can't be used to sign up") is shown as the server wrote it.
 */
function invalidText(e: HermesApiError, signup: boolean): string {
  const fields = invalidFields(e);
  if (!fields.length) return e.message;
  if (fields.includes("email")) return EMAIL_INVALID;
  if (fields.includes("name")) return "Enter a name up to 80 characters.";
  if (fields.includes("password")) return signup ? "Use at least 8 characters for your password." : "Email or password is wrong.";
  if (fields.includes("code")) return "Enter the 6-digit code from the email.";
  return CHECK_FIELDS;
}

// The fixed `unauthorized` texts of services/control/src/routes/auth.ts (login, magic/verify), matched by prefix.
const UNAUTHORIZED: Array<[string, string]> = [
  ["Wrong email or password", "Email or password is wrong."],
  ["Wrong code", "That code isn’t right. Check the latest email from Vixi AI."],
  ["Code expired", "That code has expired. Send a new code."],
  ["Too many attempts", "Too many tries. Send a new code."],
];

export function signInError(e: unknown, ctx: { signup?: boolean } = {}): { text: string; update: boolean } {
  if (isClientUpdateRequired(e) || isClientUpdateMessage(e instanceof Error ? e.message : e)) return { text: CLIENT_UPDATE_MESSAGE, update: true };
  if (e instanceof HermesApiError) {
    switch (e.code) {
      case "invalid": return { text: invalidText(e, !!ctx.signup), update: false };
      case "unauthorized": return { text: UNAUTHORIZED.find(([p]) => e.message.startsWith(p))?.[1] ?? "Email or password is wrong.", update: false };
      case "conflict": return { text: "That email already has an account. Sign in instead.", update: false };
      case "rate_limited":
        // The per-address code limit (retryAfterSec) already says what to do; the generic 429 does not.
        return { text: typeof e.details?.retryAfterSec === "number" ? e.message : "Too many tries. Wait a minute and try again.", update: false };
      default: return { text: e.message, update: false };
    }
  }
  return { text: e instanceof Error ? e.message : typeof e === "string" ? e : "Something went wrong", update: false };
}
