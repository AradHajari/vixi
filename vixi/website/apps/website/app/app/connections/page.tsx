import type { Metadata } from "next";
import { Connections } from "@vixi/ui/components/app/connections";

export const metadata: Metadata = { title: "Connections" };

export default function ConnectionsPage() {
  return <Connections />;
}
