import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "terms.meta");
  return pageMetadata({ locale, path: "/terms", title: t("title"), description: t("description") });
}

/** Section anchors, in order (copy: messages → terms.sections.<id>). */
const SECTIONS = ["beta", "account", "acts", "ai", "payments", "use", "third-party", "content", "fees", "liability", "ending", "changes", "contact"] as const;

export default function Terms() {
  return <LegalPage ns="terms" ids={SECTIONS} />;
}
