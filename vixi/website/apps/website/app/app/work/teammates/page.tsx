import type { Metadata } from "next";
import { TeammatesPage } from "@vixi/ui/components/work-app/teammates";

export const metadata: Metadata = { title: "Teammates" };

export default function Page() {
  return <TeammatesPage />;
}
