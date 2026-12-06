import { EDU_STRUCT } from "@/lib/edu";
import { OG_CONTENT_TYPE, OG_SIZE, localizedOgImage } from "@/lib/og";
import { localeParams } from "@vixi/ui/lib/i18n/config";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const generateStaticParams = localeParams;
export const alt = "Vixi for students: notes, flashcards, quizzes and a tutor from your own course material.";

export default async function Image({ params }: { params: Promise<{ locale: string }> }) {
  return localizedOgImage(await paramLocale(params), async (locale) => {
    const t = await getTranslator(locale, "eduSite.students.og");
    return { eyebrow: t("eyebrow"), title: t("title"), subtitle: t("subtitle"), pose: EDU_STRUCT.students.pose };
  });
}
