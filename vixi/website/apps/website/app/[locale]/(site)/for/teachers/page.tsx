import type { Metadata } from "next";
import { EduLanding } from "@/components/edu/edu-landing";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "eduSite.teachers.meta");
  return pageMetadata({ locale, path: "/for/teachers", title: t("title"), description: t("description") });
}

/** `/for/teachers`: personal batch grading of handwritten work with teacher approval, teaching materials in chat, Classroom and Canvas with your own login (structure: lib/edu.ts, template: components/edu/edu-landing.tsx). */
export default function Page() {
  return <EduLanding page="teachers" />;
}
