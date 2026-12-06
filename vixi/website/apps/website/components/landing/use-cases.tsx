import Link from "@vixi/ui/components/i18n/link";
import { UseCaseIcon } from "@/components/use-cases/use-case-icon";
import { Chevron, LearnMore, Reveal, Section, SectionHeading } from "@/components/marketing";
import { USE_CASES, hrefForUseCase } from "@vixi/ui/lib/brand";
import { getT } from "@/lib/i18n/server";

/** All ten use cases, each with a quiet line glyph (the mascot stays in the hero, Memory and the final CTA); what's coming lives on /use-cases. */
export async function UseCases() {
  const t = await getT();
  const l = t.sub("landing.useCases");
  return (
    <Section aria-label={l("label")}>
      <Reveal>
        <SectionHeading title={l("title")} />
      </Reveal>
      <ul className="mt-12 grid grid-cols-2 gap-3 sm:mt-14 sm:gap-4 lg:grid-cols-5">
        {USE_CASES.map((u, i) => (
          <Reveal as="li" key={u.slug} index={i % 5}>
            <Link href={hrefForUseCase(u.slug)} className="lp-card card-lift group flex h-full flex-col p-5 sm:p-6">
              <UseCaseIcon slug={u.slug} />
              <span className="mt-5 block font-display text-[18px] font-semibold leading-snug tracking-[-0.018em] text-ink">
                {t(`useCases.${u.slug}.title`)}
                <Chevron className="ms-1.5 inline-block align-[-0.04em] text-muted transition-transform group-hover:translate-x-0.5 rtl:group-hover:-translate-x-0.5" />
              </span>
            </Link>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 text-center">
        <LearnMore href="/use-cases">{l("all")}</LearnMore>
      </Reveal>
    </Section>
  );
}
