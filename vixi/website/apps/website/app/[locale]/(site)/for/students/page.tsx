import type { Metadata } from "next";
import { EduLanding } from "@/components/edu/edu-landing";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "eduSite.students.meta");
  return pageMetadata({ locale, path: "/for/students", title: t("title"), description: t("description") });
}

/** `/for/students`: personal study in the chat: a tutor with graphs and page citations, flashcards, quizzes, plans and phone capture (structure: lib/edu.ts, template: components/edu/edu-landing.tsx). */
export default function Page() {
  return <EduLanding page="students" />;
}
