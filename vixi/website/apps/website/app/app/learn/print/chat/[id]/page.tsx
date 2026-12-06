import { Suspense } from "react";
import type { Metadata } from "next";
import { ChatPrint } from "@vixi/ui/components/learn/print/chat-print";

export const metadata: Metadata = { title: "Chat export" };

export default async function ChatPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Suspense><ChatPrint id={decodeURIComponent(id)} /></Suspense>;
}
