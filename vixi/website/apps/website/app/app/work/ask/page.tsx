import { Suspense } from "react";
import type { Metadata } from "next";
import { AskPage } from "@vixi/ui/components/work-app/ask";

export const metadata: Metadata = { title: "Ask" };

export default function Page() {
  return <Suspense><AskPage /></Suspense>;
}
