import type { Metadata } from "next";
import { Suspense } from "react";
import { BillingPage } from "@vixi/ui/components/app/billing";

export const metadata: Metadata = { title: "Plan & billing" };

export default function Page() {
  return <Suspense><BillingPage /></Suspense>;
}
