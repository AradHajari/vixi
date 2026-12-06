import type { Metadata } from "next";
import { AutomationDetailPage } from "@vixi/ui/components/automations/automations-page";

export const metadata: Metadata = { title: "Automation" };

export default function Page() {
  return <AutomationDetailPage />;
}
