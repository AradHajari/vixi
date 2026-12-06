import type { Metadata } from "next";
import { AdminIndex } from "@vixi/ui/components/work-app/admin";

export const metadata: Metadata = { title: "Admin" };

export default function Page() {
  return <AdminIndex />;
}
