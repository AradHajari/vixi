// Sign-in / sign-up errors in plain words (no React: unit-tested in auth-errors.test.ts). The form turns a key into
// auth.form.errors.<key>; null means "no mapping", so errorMessage() handles it as before (server copy, 426, network).
import { HermesApiError, invalidFields, isFullEmail } from "@hermes/client";

export { isFullEmail };

export type AuthErrorKey =
  | "emailInvalid" | "passwordShort" | "codeFormat" | "codeWrong" | "codeExpired" | "codeAttempts"
  | "wrongPassword" | "emailTaken" | "nameInvalid" | "tooMany" | "checkFields";

export type AuthField = "email" | "password" | "code" | "name";

/** When the server rejects several fields, the one we point at first (top to bottom on the form). */
const FIELD_ORDER: AuthField[] = ["email", "name", "password", "code"];

// The fixed `unauthorized` texts of services/control/src/routes/auth.ts (login, magic/verify). Matched by prefix; any
// other text falls through to the server copy.
const UNAUTHORIZED: Array<[string, AuthErrorKey]> = [
  ["Wrong email or password", "wrongPassword"],
  ["Wrong code", "codeWrong"],
  ["Code expired", "codeExpired"],
  ["Too many attempts", "codeAttempts"],
];

/** The first rejected auth field of a 400 `invalid`, in form order, or null. */
export function invalidAuthField(e: unknown): AuthField | null {
  const fields = invalidFields(e);
  return FIELD_ORDER.find((f) => fields.includes(f)) ?? null;
}

export function authErrorKey(e: unknown, ctx: { mode: "signin" | "signup" }): AuthErrorKey | null {
  if (!(e instanceof HermesApiError)) return null;
  switch (e.code) {
    case "invalid": {
      const field = invalidAuthField(e);
      if (field === "email") return "emailInvalid";
      if (field === "password") return ctx.mode === "signup" ? "passwordShort" : "wrongPassword";
      if (field === "code") return "codeFormat";
      if (field === "name") return "nameInvalid";
      // Another schema field ("ageConfirmed: Expected boolean") is developer wording; a hand-written reason
      // ("This email address can't be used to sign up") has no field and is shown as the server wrote it.
      return invalidFields(e).length ? "checkFields" : null;
    }
    case "unauthorized":
      return UNAUTHORIZED.find(([prefix]) => e.message.startsWith(prefix))?.[1] ?? null;
    case "conflict":
      return "emailTaken";
    case "rate_limited":
      // The per-address code limit (with retryAfterSec) already says what to do; the generic 429 does not.
      return typeof e.details?.retryAfterSec === "number" ? null : "tooMany";
    default:
      return null;
  }
}

/** The input an error key points at (it gets aria-invalid and focus), or null for form-level errors. */
export function authErrorField(k: AuthErrorKey | null): AuthField | null {
  switch (k) {
    case "emailInvalid": return "email";
    case "passwordShort": case "wrongPassword": return "password";
    case "codeFormat": case "codeWrong": case "codeExpired": case "codeAttempts": return "code";
    case "nameInvalid": return "name";
    default: return null;
  }
}

/** Seconds a 429 asked us to wait (`details.retryAfterSec`, else the Retry-After header), or null when it did not say. */
export function retryAfterSec(e: unknown): number | null {
  if (!(e instanceof HermesApiError) || e.status !== 429) return null;
  const d = e.details?.retryAfterSec;
  if (typeof d === "number" && Number.isFinite(d) && d > 0) return Math.ceil(d);
  return e.retryAfterMs && e.retryAfterMs > 0 ? Math.ceil(e.retryAfterMs / 1000) : null;
}

/** A countdown as m:ss ("1:05", "0:09"), h:mm:ss from an hour (the wrong-code lockout lasts hours). */
export function countdown(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
}
