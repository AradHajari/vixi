import type { Metadata } from "next";
import { Notice } from "@/components/form-bits";
import { AuthShell } from "@/components/shells";
import { enabledSocialProviders } from "@/lib/auth";
import { safeNext } from "@/lib/session";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

/** Keep an in-progress app sign-in (the signed OAuth query) when switching to sign-up. */
function signUpHref(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (typeof v === "string") q.set(k, v);
  const s = q.toString();
  return s ? `/sign-up?${s}` : "/sign-up";
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const social = enabledSocialProviders();
  // Present when an app (an agent, the desktop app) sent the person here to sign in.
  const forApp = typeof params.client_id === "string";
  return (
    <AuthShell
      title="Sign in"
      subtitle={forApp ? "Sign in to continue to your Vixi." : "Welcome back. Sign in to open your Vixi."}
    >
      {params.error === "link_expired" ? (
        <div className="mb-5">
          <Notice kind="error">That sign-in link has expired or was already used. Sign in to continue.</Notice>
        </div>
      ) : null}
      {params.sso === "failed" ? (
        <div className="mb-5">
          <Notice kind="error">Single sign-on didn&apos;t complete. Try again, or ask your team&apos;s admin to check the setup.</Notice>
        </div>
      ) : null}
      <SignInForm next={safeNext(params.next)} google={social.google} apple={social.apple} signUpHref={signUpHref(params)} />
    </AuthShell>
  );
}
