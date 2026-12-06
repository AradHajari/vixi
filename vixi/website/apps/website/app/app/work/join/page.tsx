import { Suspense } from "react";
import type { Metadata } from "next";
import { JoinOrg } from "@vixi/ui/components/work-app/join";

export const metadata: Metadata = { title: "Join your team" };

export default function Page() {
  return <Suspense><JoinOrg /></Suspense>;
}
