import type { Metadata } from "next";
import { EduLanding } from "@/components/edu/edu-landing";
import { DemoMessages } from "@/components/i18n/demo-messages";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "eduSite.hub.meta");
  return pageMetadata({ locale, path: "/education", title: t("title"), description: t("description") });
}

/** `/education`: Vixi AI for Education, with entry points for students, teachers and schools (structure: lib/edu.ts, template: components/edu/edu-landing.tsx). */
export default function Page() {
  return <DemoMessages><EduLanding page="hub" /></DemoMessages>;
}
