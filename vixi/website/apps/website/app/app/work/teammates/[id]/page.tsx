import type { Metadata } from "next";
import { TeammateDetail } from "@vixi/ui/components/work-app/teammate-detail";

export const metadata: Metadata = { title: "Teammate" };

export default function Page() {
  return <TeammateDetail />;
}
