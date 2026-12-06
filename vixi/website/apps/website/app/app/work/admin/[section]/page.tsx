import type { Metadata } from "next";
import { AdminPage } from "@vixi/ui/components/work-app/admin";

export const metadata: Metadata = { title: "Admin" };

export default function Page() {
  return <AdminPage />;
}
