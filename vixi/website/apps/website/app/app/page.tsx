import type { Metadata } from "next";
import { Suspense } from "react";
import { Chat } from "@vixi/ui/components/app/chat";

export const metadata: Metadata = { title: "Chat" };

export default function ChatPage() {
  return <Suspense><Chat /></Suspense>;
}
