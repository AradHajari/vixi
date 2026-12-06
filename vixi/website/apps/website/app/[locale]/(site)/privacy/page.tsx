import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "privacy.meta");
  return pageMetadata({ locale, path: "/privacy", title: t("title"), description: t("description") });
}

/** Section anchors, in order (copy: messages → privacy.sections.<id>). */
const SECTIONS = ["collect", "use", "device", "models", "sharing", "vault", "payments", "billing", "retention", "security", "rights", "children", "changes", "contact"] as const;

export default function Privacy() {
  return <LegalPage ns="privacy" ids={SECTIONS} />;
}
