import type { Metadata } from "next";
import { WorkflowsPage } from "@vixi/ui/components/work-app/workflows";

export const metadata: Metadata = { title: "Workflows" };

export default function Page() {
  return <WorkflowsPage />;
}
