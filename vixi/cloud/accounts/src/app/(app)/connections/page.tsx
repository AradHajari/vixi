import type { Metadata } from "next";
import { AppShell, Section } from "@/components/shells";
import { catalogWire, listAccounts } from "@/lib/connectors/service";
import { requireSession } from "@/lib/session";
import { ConnectionList } from "./connection-list";

export const metadata: Metadata = { title: "Apps" };
export const dynamic = "force-dynamic";

/** The apps Vixi can use for this account. Connecting happens from Vixi (it asks when it needs an app). */
export default async function ConnectionsPage() {
  const session = await requireSession("/connections");
  const { accounts } = await listAccounts(session.user.id);
  const names = Object.fromEntries(catalogWire().connectors.map((c) => [c.slug, c.name]));
  const connected = accounts.filter((a) => a.status !== "pending");
  return (
    <AppShell active="/connections">
      <h1 className="display text-[40px] mb-10">Apps</h1>
      <Section
        title="Connected apps"
        description="Apps Vixi can use for you. Ask Vixi to connect one, or open Connectors in the Vixi app. Disconnecting removes Vixi's access."
      >
        <ConnectionList
          initial={connected.map((a) => ({
            id: a.connectionId,
            app: names[a.connector] ?? a.connector,
            label: a.alias ? `${a.alias} (${a.label})` : a.label,
            status: a.status,
          }))}
        />
      </Section>
    </AppShell>
  );
}
