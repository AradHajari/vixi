import { AUDIENCE_PAGES, audiencePages, getAudience } from "@/lib/audiences";
import { OG_CONTENT_TYPE, OG_SIZE, localizedOgImage } from "@/lib/og";
import { localeSlugParams } from "@vixi/ui/lib/i18n/config";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const alt = "Vixi, your personal AI agent from Vixi AI";

export function generateStaticParams() {
  return localeSlugParams("audience", AUDIENCE_PAGES.map((a) => a.slug));
}

export default async function Image({ params }: { params: Promise<{ locale: string; audience: string }> }) {
  const { audience } = await params;
  return localizedOgImage(await paramLocale(params), async (locale) => {
    const tr = await getTranslator(locale);
    const a = getAudience(audience, tr) ?? audiencePages(tr)[0];
    return { title: a.ogTitle, subtitle: a.ogSubtitle, pose: a.pose };
  });
}
