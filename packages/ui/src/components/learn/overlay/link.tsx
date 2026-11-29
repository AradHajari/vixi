"use client";
// Links inside chat cards and study overlays: `/app?…` hrefs keep the open chat (?s=), see inChat().
import Link from "../../../platform/router";
import { useSearchParams } from "../../../platform/router";
import { useCallback, type ComponentProps } from "react";
import { inChat } from "./target";

export function ChatLink({ href, ...p }: ComponentProps<typeof Link>) {
  const s = useSearchParams()?.get("s") ?? null;
  return <Link {...p} href={typeof href === "string" ? inChat(href, s) : href} />;
}

/** inChat() bound to the open chat, for router.push / replace. */
export function useChatHref(): (href: string) => string {
  const s = useSearchParams()?.get("s") ?? null;
  return useCallback((href: string) => inChat(href, s), [s]);
}
