import type { Metadata } from "next";
import { WorkRoot } from "@vixi/ui/components/work-app/work-root";
import "@vixi/ui/components/work-app/work.css";

export const metadata: Metadata = { title: { default: "Vixi AI for Work", template: "%s · Vixi AI for Work" } };

export default function WorkLayout({ children }: { children: React.ReactNode }) {
  return <WorkRoot>{children}</WorkRoot>;
}
