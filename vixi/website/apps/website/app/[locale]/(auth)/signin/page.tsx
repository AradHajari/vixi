import type { Metadata } from "next";
import { AuthPage } from "@/components/auth-page";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "auth.signin.meta");
  return pageMetadata({ locale, path: "/signin", title: t("title"), description: t("description") });
}

export default function SignIn() {
  return <AuthPage mode="signin" />;
}
