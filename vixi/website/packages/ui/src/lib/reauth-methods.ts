// The ways control accepts to confirm it's you, from a 403 `reauth_required` (`details.methods`), for the in-place step-up
// (components/app/step-up.tsx): "passkey" (a step-up assertion), "password", "email_code" and "google" (no sign-out).
import { HermesApiError } from "@hermes/client";

/** `details.methods` of a 403 `reauth_required` (an empty list from a server that names none), or null for any other error. */
export function reauthMethodsOf(e: unknown): string[] | null {
  if (!(e instanceof HermesApiError) || e.code !== "reauth_required") return null;
  const d = e.details ?? ((e.body?.error as { details?: Record<string, unknown> } | undefined)?.details);
  return Array.isArray(d?.methods) ? (d!.methods as unknown[]).filter((m): m is string => typeof m === "string") : [];
}

/** True when `methods` holds a way that confirms in place with no sign-out (the panel then has something to show). */
export const hasInPlaceMethod = (methods: readonly string[] | undefined): boolean =>
  !!methods?.some((m) => m === "password" || m === "email_code" || m === "google");
