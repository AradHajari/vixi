import type { Metadata } from "next";
import { ApprovalsPage } from "@vixi/ui/components/work-app/approvals";

export const metadata: Metadata = { title: "Approvals" };

export default function Page() {
  return <ApprovalsPage />;
}
