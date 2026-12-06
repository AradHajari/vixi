import type { Metadata } from "next";
import { Suspense } from "react";
import { PrintPage } from "@vixi/ui/components/learn/print/print-page";

export const metadata: Metadata = { title: "Print" };

export default async function PrintRoute({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  return <Suspense><PrintPage kind={kind} id={id} /></Suspense>;
}
