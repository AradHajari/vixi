import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Redirect, redirectMetadata } from "@/components/site/redirect";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.redirect");
  return redirectMetadata("/help", t("docs"));
}

export default async function HelpRedirect() {
  const t = await getTranslations("pages.redirect");
  return <Redirect to="/docs" label={t("docs")} />;
}
