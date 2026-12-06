import { getUseCase, allUseCases, USE_CASE_SLUGS } from "@/lib/use-cases";
import { OG_CONTENT_TYPE, OG_SIZE, localizedOgImage } from "@/lib/og";
import { localeSlugParams } from "@vixi/ui/lib/i18n/config";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";

export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
export const alt = "Vixi AI use case: Vixi, your personal AI agent";

export function generateStaticParams() {
  return localeSlugParams("slug", USE_CASE_SLUGS);
}

export default async function Image({ params }: { params: Promise<{ locale: string; slug: string }> }) {
  const { slug } = await params;
  return localizedOgImage(await paramLocale(params), async (locale) => {
    const tr = await getTranslator(locale);
    const uc = getUseCase(slug, tr) ?? allUseCases(tr)[0];
    // two lines: after the first sentence, or at the space nearest the middle
    let title = (uc.ogTitle ?? uc.headline).replace(/([.。]) ?(?=\S)/, "$1\n");
    if (!title.includes("\n") && title.length > 16) {
      const mid = title.length / 2;
      const spaces = [...title.matchAll(/ /g)].map((m) => m.index ?? 0);
      const at = spaces.reduce((best, i) => (Math.abs(i - mid) < Math.abs(best - mid) ? i : best), spaces[0] ?? -1);
      if (at > 0) title = `${title.slice(0, at)}\n${title.slice(at + 1)}`;
    }
    return {
      eyebrow: uc.status === "soon" ? tr("useCasePage.og.soonEyebrow", { feature: uc.title }) : uc.title,
      title,
      subtitle: uc.ogSubtitle,
      pose: uc.pose,
    };
  });
}
