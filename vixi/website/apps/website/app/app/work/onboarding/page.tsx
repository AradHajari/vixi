import { Suspense } from "react";
import type { Metadata } from "next";
import { Onboarding } from "@vixi/ui/components/work-app/onboarding";

export const metadata: Metadata = { title: "Create a company team" };

export default function Page() {
  return <Suspense><Onboarding /></Suspense>;
}
