import type { Metadata } from "next";
import { KnowsPage } from "@vixi/ui/components/app/knows-page";

export const metadata: Metadata = { title: "What Vixi knows" };

export default function Page() {
  return <KnowsPage />;
}
