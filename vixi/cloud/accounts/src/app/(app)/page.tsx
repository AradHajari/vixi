import type { Metadata } from "next";
import { AppShell } from "@/components/shells";
import { requireSession } from "@/lib/session";
import { AgentLauncher } from "./agent-launcher";

export const metadata: Metadata = { title: "Open Vixi" };
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await requireSession("/");
  const first = session.user.name.split(" ")[0] || "there";
  return (
    <AppShell active="/">
      <AgentLauncher firstName={first} emailVerified={session.user.emailVerified} />
    </AppShell>
  );
}
