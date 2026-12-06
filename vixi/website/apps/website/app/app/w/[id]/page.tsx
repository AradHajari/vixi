import type { Metadata } from "next";
import { WorkspacePage } from "@vixi/ui/components/app/workspaces/workspace-page";

export const metadata: Metadata = { title: "Workspace" };

export default function Page() {
  return <WorkspacePage />;
}
