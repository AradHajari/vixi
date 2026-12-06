import { DemoMessages } from "@/components/i18n/demo-messages";

/** The Enterprise page plays the demo gallery (components/work/enterprise-gallery.tsx): it gets the demo scripts (see lib/i18n/client-messages.ts). */
export default function EnterpriseLayout({ children }: { children: React.ReactNode }) {
  return <DemoMessages>{children}</DemoMessages>;
}
