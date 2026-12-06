import type { Metadata } from "next";
import { AgentDetailPage } from "@vixi/ui/components/agents/agents-page";

export const metadata: Metadata = { title: "Agent" };

export default function Page() {
  return <AgentDetailPage />;
}
