import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "deleteAccount.meta");
  return pageMetadata({ locale, path: "/delete-account", title: t("title"), description: t("description") });
}

/** Section anchors, in order (copy: messages → deleteAccount.sections.<id>). Linked from the Play Data safety form. */
const SECTIONS = ["how", "app", "web", "email", "erased", "retained", "org", "contact"] as const;

export default function DeleteAccount() {
  return <LegalPage ns="deleteAccount" ids={SECTIONS} />;
}
