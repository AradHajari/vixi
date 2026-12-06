import type { Metadata } from "next";
import { WorkHome } from "@vixi/ui/components/work-app/home";

export const metadata: Metadata = { title: { absolute: "Vixi AI for Work" } };

export default function Page() {
  return <WorkHome />;
}
