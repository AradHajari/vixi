import { DemoMessages } from "@/components/i18n/demo-messages";

/** Use-case pages play demos: they get the demo scripts (see lib/i18n/client-messages.ts). */
export default function UseCaseLayout({ children }: { children: React.ReactNode }) {
  return <DemoMessages>{children}</DemoMessages>;
}
