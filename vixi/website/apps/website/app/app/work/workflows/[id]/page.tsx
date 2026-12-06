import type { Metadata } from "next";
import { WorkflowDetail } from "@vixi/ui/components/work-app/workflow-detail";

export const metadata: Metadata = { title: "Workflow" };

export default function Page() {
  return <WorkflowDetail />;
}
