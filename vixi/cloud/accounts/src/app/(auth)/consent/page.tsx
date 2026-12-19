import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/shells";
import { getSession } from "@/lib/session";
import { ConsentForm } from "./consent-form";

export const metadata: Metadata = { title: "Allow access" };
export const dynamic = "force-dynamic";

const CLIENT_NAMES: Record<string, string> = { "vixi-desktop": "Vixi for desktop", "vixi-agent": "Your Vixi" };
const SCOPE_TEXT: Record<string, string> = {
  openid: "Confirm it's you",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay signed in until you sign out",
};

export default async function ConsentPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const session = await getSession();
  if (!session) redirect("/sign-in");
  const client = params.client_id ?? "";
  const name = CLIENT_NAMES[client] ?? "An app";
  const scopes = (params.scope ?? "openid").split(" ").filter(Boolean);
  return (
    <AuthShell title={`Allow ${name}?`} subtitle={<>Signed in as {session.user.email}.</>}>
      <ul className="card !p-5 grid gap-3 mb-6" aria-label="What this allows">
        {scopes.map((s) => (
          <li key={s} className="flex gap-3 items-center text-[15px]">
            <span aria-hidden="true" className="inline-block size-1.5 rounded-full bg-accent" />
            {SCOPE_TEXT[s] ?? s}
          </li>
        ))}
        {client === "vixi-desktop" ? (
          <li className="flex gap-3 items-center text-[15px]">
            <span aria-hidden="true" className="inline-block size-1.5 rounded-full bg-accent" />
            Use Vixi models within your plan&apos;s daily allowance
          </li>
        ) : null}
      </ul>
      <ConsentForm scope={scopes.join(" ")} />
    </AuthShell>
  );
}
