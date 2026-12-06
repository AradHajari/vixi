"use client";

import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/**
 * Browser auth client. `oauthProviderClient` carries the signed OAuth query from the sign-in page
 * URL into sign-in requests, so signing in during an agent's OIDC flow continues straight back to
 * the agent with no extra code here.
 */
export const authClient = createAuthClient({
  basePath: "/api/auth",
  plugins: [oauthProviderClient(), passkeyClient(), emailOTPClient()],
});

/** Human copy for Better Auth error codes; falls back to the server's message. */
export function authErrorMessage(err: { code?: string | undefined; message?: string | undefined } | null | undefined): string {
  const map: Record<string, string> = {
    INVALID_EMAIL_OR_PASSWORD: "That email and password don't match.",
    EMAIL_NOT_VERIFIED: "Confirm your email first. We just sent you a new link.",
    USER_ALREADY_EXISTS: "There's already an account with that email. Sign in instead.",
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "There's already an account with that email. Sign in instead.",
    PASSWORD_TOO_SHORT: "Use at least 10 characters for your password.",
    INVALID_OTP: "That code isn't right. Check the email and try again.",
    OTP_EXPIRED: "That code has expired. Ask for a new one.",
    TOO_MANY_ATTEMPTS: "Too many tries. Ask for a new code.",
    INVALID_TOKEN: "This link has expired or was already used.",
  };
  const known = err?.code ? map[err.code] : undefined;
  if (known) return known;
  return err?.message || "Something went wrong. Try again.";
}
