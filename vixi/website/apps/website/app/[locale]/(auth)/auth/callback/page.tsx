import type { Metadata } from "next";
import { Suspense } from "react";
import { OAuthCallback } from "@vixi/ui/components/oauth-callback";
import { NextSearchParams } from "@/components/next-search-params";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const t = await getTranslator(await paramLocale(params), "auth.callback.meta");
  return { title: t("title"), robots: { index: false } };
}

export default function AuthCallback() {
  return <Suspense><NextSearchParams><OAuthCallback /></NextSearchParams></Suspense>;
}
