import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { IconTile } from "@/components/marketing/icons";
import { Reveal } from "@/components/marketing/reveal";
import { Chevron, LearnMore, Section, SectionHeading, StatusBadge } from "@/components/marketing/section";
import { USE_CASES, hrefForUseCase } from "@/lib/use-cases";

/** "What Vixi can do." Ten cards to the use case pages; payments says Soon. */
export async function UseCases() {
  const t = await getTranslations("showcase.useCases");
  return (
    <Section id="use-cases" aria-labelledby="use-cases-title">
      <Reveal><SectionHeading id="use-cases-title" title={t("title")} /></Reveal>
      <ul className="mt-12 grid grid-cols-2 gap-3 sm:mt-14 sm:gap-4 lg:grid-cols-5">
        {USE_CASES.map((u, i) => (
          <Reveal as="li" key={u.slug} index={i % 5}>
            <Link href={hrefForUseCase(u.slug)} className="lp-card card-lift flex h-full min-h-[120px] flex-col justify-between gap-5 p-5 sm:p-6">
              <span className="flex items-start justify-between gap-2">
                <IconTile name={u.icon} size={32} className="rounded-[10px]" />
                {u.status === "soon" && <StatusBadge status="soon">{t("soon")}</StatusBadge>}
              </span>
              <span className="inline-flex items-center gap-1.5 font-display text-[18px] font-semibold tracking-[-0.015em] text-ink">
                {t(`names.${u.slug}`)}<Chevron />
              </span>
            </Link>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 text-center"><LearnMore href="/use-cases">{t("all")}</LearnMore></Reveal>
    </Section>
  );
}
