import { getTranslations } from "next-intl/server";
import { ogImage } from "@/lib/og";
import { CARD_IDS, SECTION_CARDS } from "@/lib/og-cards";
import { USE_CASES } from "@/lib/use-cases";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return CARD_IDS.map((id) => ({ card: `${id}.png` }));
}

export async function GET(_req: Request, { params }: { params: Promise<{ card: string }> }) {
  const id = (await params).card.replace(/\.png$/, "");
  const useCase = USE_CASES.find((u) => `use-cases-${u.slug}` === id);
  if (useCase) {
    const t = await getTranslations("useCases");
    const eyebrow = t(`items.${useCase.slug}.title`) + (useCase.status === "soon" ? ` · ${t("soon")}` : "");
    return ogImage({ eyebrow, title: t(`items.${useCase.slug}.headline`), subtitle: t(`items.${useCase.slug}.short`), pose: useCase.pose });
  }
  const t = await getTranslations("common.og");
  return ogImage({ eyebrow: t(`${id}.eyebrow`), title: t(`${id}.title`), subtitle: t(`${id}.subtitle`), pose: SECTION_CARDS[id] ?? "wave" });
}
