import { OG_CONTENT_TYPE, OG_SIZE, localizedOgImage } from "@/lib/og";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";
import { localeParams } from "@vixi/ui/lib/i18n/config";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const generateStaticParams = localeParams;
export const alt = "Create your Vixi: Vixi saying hi.";

export default async function Image({ params }: { params: Promise<{ locale: string }> }) {
  return localizedOgImage(await paramLocale(params), async (locale) => {
    const t = await getTranslator(locale, "auth.signup.og");
    return { eyebrow: t("eyebrow"), title: t("title"), subtitle: t("subtitle"), pose: "hello2" };
  });
}
