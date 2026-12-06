import type { Metadata } from "next";
import { AutomationsPage } from "@vixi/ui/components/automations/automations-page";

export const metadata: Metadata = { title: "Automations" };

export default function Page() {
  return <AutomationsPage />;
}
