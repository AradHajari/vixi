"use client";

import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { ssoClient } from "@better-auth/sso/client";
import { emailOTPClient, organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

/**
 * Browser auth client. `oauthProviderClient` carries the signed OAuth query from the sign-in page
 * URL into sign-in requests, so signing in during an agent's OIDC flow continues straight back to
 * the agent with no extra code here.
 */
export const authClient = createAuthClient({
  basePath: "/api/auth",
  plugins: [oauthProviderClient(), passkeyClient(), emailOTPClient(), organizationClient(), ssoClient({ domainVerification: { enabled: true } })],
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
    ORGANIZATION_ALREADY_EXISTS: "That team address is taken. Try another.",
    ORGANIZATION_SLUG_ALREADY_TAKEN: "That team address is taken. Try another.",
    USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION: "They're already on the team.",
    USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: "They already have an invitation.",
    INVITATION_NOT_FOUND: "This invitation has expired or was withdrawn.",
    YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION: "This invitation was sent to a different email address. Sign in with that one.",
    EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION: "Confirm your email address first.",
    YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER: "Make someone else an owner before you leave.",
    YOU_CANNOT_LEAVE_THE_ORGANIZATION_WITHOUT_AN_OWNER: "Make someone else an owner before you leave.",
    DOMAIN_VERIFICATION_FAILED: "We couldn't find the TXT record yet. DNS changes can take a while; try again in a few minutes.",
    NO_PENDING_VERIFICATION: "That verification expired. Ask for a new record.",
  };
  const known = err?.code ? map[err.code] : undefined;
  if (known) return known;
  return err?.message || "Something went wrong. Try again.";
}
