import type { Metadata } from "next";
import { AuthShell } from "@/components/shells";
import { enabledSocialProviders } from "@/lib/auth";
import { SignUpForm } from "./sign-up-form";

export const metadata: Metadata = { title: "Create your account" };
export const dynamic = "force-dynamic";

export default function SignUpPage() {
  const social = enabledSocialProviders();
  return (
    <AuthShell title="Create your account" subtitle="One account for Vixi on the web, your computer and your phone.">
      <SignUpForm google={social.google} apple={social.apple} />
    </AuthShell>
  );
}
