import type { Metadata } from "next";
import { AppShell } from "@/components/shells";
import { UsageMeter } from "@/components/usage-meter";
import { planForUser } from "@/lib/instances";
import { requireSession } from "@/lib/session";
import { AgentLauncher } from "./agent-launcher";

export const metadata: Metadata = { title: "Open Vixi" };
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await requireSession("/");
  const first = session.user.name.split(" ")[0] || "there";
  const plan = session.user.emailVerified ? await planForUser(session.user.id) : null;
  return (
    <AppShell active="/">
      <AgentLauncher firstName={first} emailVerified={session.user.emailVerified} />
      {plan ? <UsageMeter userId={session.user.id} plan={plan} /> : null}
    </AppShell>
  );
}
