import type { Metadata } from "next";
import { NewWorkflow } from "@vixi/ui/components/work-app/workflow-new";

export const metadata: Metadata = { title: "New workflow" };

export default function Page() {
  return <NewWorkflow />;
}
