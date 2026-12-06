import type { Metadata } from "next";
import { AppShell, Section } from "@/components/shells";
import { requireSession } from "@/lib/session";
import { listShares } from "@/lib/shares";
import { LinkList } from "./link-list";

export const metadata: Metadata = { title: "Shared links" };
export const dynamic = "force-dynamic";

export default async function LinksPage() {
  const session = await requireSession("/links");
  const shares = await listShares(session.user.id);
  return (
    <AppShell active="/links">
      <h1 className="display text-[40px] mb-10">Shared links</h1>
      <Section
        title="Your links"
        description="Chats and files you shared from Vixi. Anyone with a link can read it until it expires or you stop sharing it."
      >
        <LinkList initial={shares} />
      </Section>
    </AppShell>
  );
}
