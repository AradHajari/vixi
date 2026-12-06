import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Redirect, redirectMetadata } from "@/components/site/redirect";
import { SIGN_IN_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.redirect");
  return redirectMetadata("/signin", t("app"));
}

export default async function SignInRedirect() {
  const t = await getTranslations("pages.redirect");
  return <Redirect to={SIGN_IN_URL} label={t("app")} />;
}
