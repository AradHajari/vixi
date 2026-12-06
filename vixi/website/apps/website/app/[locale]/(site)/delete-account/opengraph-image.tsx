import { OG_CONTENT_TYPE, OG_SIZE, localizedOgImage } from "@/lib/og";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";
import { localeParams } from "@vixi/ui/lib/i18n/config";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const generateStaticParams = localeParams;
export const alt = "Delete your Vixi AI account: how to delete your account and data.";

// The page's own heading copy (already translated): a page that sets its own Open Graph metadata no longer inherits a parent's image.
export default async function Image({ params }: { params: Promise<{ locale: string }> }) {
  return localizedOgImage(await paramLocale(params), async (locale) => {
    const t = await getTranslator(locale, "deleteAccount");
    return { title: t("title"), subtitle: t("meta.description"), pose: "shield" };
  });
}
