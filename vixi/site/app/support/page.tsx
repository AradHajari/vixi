import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Redirect, redirectMetadata } from "@/components/site/redirect";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.redirect");
  return redirectMetadata("/support", t("docs"));
}

export default async function SupportRedirect() {
  const t = await getTranslations("pages.redirect");
  return <Redirect to="/docs" label={t("docs")} />;
}
