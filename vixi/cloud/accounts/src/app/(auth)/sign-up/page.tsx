import type { Metadata } from "next";
import { AuthShell } from "@/components/shells";
import { enabledSocialProviders } from "@/lib/auth";
import { SignUpForm } from "./sign-up-form";

export const metadata: Metadata = { title: "Create your account" };
export const dynamic = "force-dynamic";

/** Query keys the OAuth provider adds when it sends someone here; not part of the original request. */
const PROVIDER_KEYS = new Set(["sig", "exp", "prompt", "next", "error"]);

/**
 * When an app (the mobile app with prompt=create, or a sign-in that switched to sign-up) sent the
 * person here, the authorize request to resume once the account exists and is verified. A path on
 * this host, so the verification link's callbackURL check accepts it.
 */
function resumeAuthorize(params: Record<string, string | undefined>): string | null {
  if (typeof params.client_id !== "string" || params.response_type !== "code") return null;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (typeof v === "string" && !PROVIDER_KEYS.has(k)) q.set(k, v);
  return `/api/auth/oauth2/authorize?${q.toString()}`;
}

function signInHref(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (typeof v === "string" && k !== "prompt") q.set(k, v);
  const s = q.toString();
  return s ? `/sign-in?${s}` : "/sign-in";
}

export default async function SignUpPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const social = enabledSocialProviders();
  return (
    <AuthShell title="Create your account" subtitle="One account for Vixi on the web, your computer and your phone.">
      <SignUpForm google={social.google} apple={social.apple} next={resumeAuthorize(params) ?? "/"} signInHref={signInHref(params)} />
    </AuthShell>
  );
}
