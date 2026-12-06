import type { Metadata } from "next";
import { AuthShell } from "@/components/shells";
import { ResendVerification } from "./resend";

export const metadata: Metadata = { title: "Confirm your email" };
export const dynamic = "force-dynamic";

export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ email?: string; error?: string }> }) {
  const { email, error } = await searchParams;
  if (error) {
    return (
      <AuthShell title="That link didn't work" subtitle="It may have expired or been used already. Ask for a new one below.">
        <ResendVerification initialEmail={email ?? ""} />
      </AuthShell>
    );
  }
  return (
    <AuthShell
      title="Check your inbox"
      subtitle={
        <>
          We sent a confirmation link to {email ? <strong className="text-ink font-medium">{email}</strong> : "your email"}. Open
          it on this device to finish. Then we&apos;ll set up your Vixi.
        </>
      }
    >
      <ResendVerification initialEmail={email ?? ""} />
    </AuthShell>
  );
}
