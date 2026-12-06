import type { Metadata } from "next";
import { AuthShell } from "@/components/shells";
import { RequestReset, SetNewPassword } from "./forms";

export const metadata: Metadata = { title: "Reset your password" };
export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token, error } = await searchParams;
  if (token) {
    return (
      <AuthShell title="Choose a new password" subtitle="You'll be signed out on your other devices.">
        <SetNewPassword token={token} />
      </AuthShell>
    );
  }
  return (
    <AuthShell
      title="Reset your password"
      subtitle={error ? "That link has expired. Ask for a new one." : "Enter your email and we'll send you a link to choose a new password."}
    >
      <RequestReset />
    </AuthShell>
  );
}
