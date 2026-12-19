import { desc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { AppShell, Section } from "@/components/shells";
import { getDb } from "@/db";
import { pushDevice } from "@/db/schema/app";
import { requireSession } from "@/lib/session";
import { DeviceList } from "./device-list";

export const metadata: Metadata = { title: "Devices & downloads" };
export const dynamic = "force-dynamic";

const DOWNLOADS = [
  { name: "Mac", detail: "macOS 14 or later, Apple silicon and Intel", href: "https://tavix.dev/download/mac" },
  { name: "Windows", detail: "Windows 11", href: "https://tavix.dev/download/windows" },
  { name: "iPhone and iPad", detail: "iOS 18 or later", href: "https://tavix.dev/download/ios" },
  { name: "Android", detail: "Android 12 or later", href: "https://tavix.dev/download/android" },
] as const;

export default async function DevicesPage() {
  const session = await requireSession("/devices");
  const devices = await getDb()
    .select({ id: pushDevice.id, platform: pushDevice.platform, name: pushDevice.deviceName, updatedAt: pushDevice.lastSeenAt })
    .from(pushDevice)
    .where(eq(pushDevice.userId, session.user.id))
    .orderBy(desc(pushDevice.lastSeenAt));
  return (
    <AppShell active="/devices">
      <h1 className="display text-[40px] mb-10">Devices &amp; downloads</h1>
      <Section title="Get the apps" description="Sign in with this account and your Vixi is there, with notifications when it needs you.">
        <ul className="grid gap-4 sm:grid-cols-2">
          {DOWNLOADS.map((d) => (
            <li key={d.name}>
              <a href={d.href} className="card flex items-center justify-between gap-4 hover:shadow-lg transition-shadow">
                <span>
                  <span className="font-medium block">{d.name}</span>
                  <span className="muted text-[14px]">{d.detail}</span>
                </span>
                <span aria-hidden="true" className="muted">
                  ↓
                </span>
              </a>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Getting notifications" description="Phones and computers where Vixi can reach you. Remove one to stop its notifications.">
        <DeviceList initial={devices.map((d) => ({ id: d.id, platform: d.platform, name: d.name, updatedAt: d.updatedAt.toISOString() }))} />
      </Section>
    </AppShell>
  );
}
