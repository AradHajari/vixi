import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import { Chevron, PillLink, Reveal, Section } from "@/components/marketing";
import { CtaBand, UseCaseCard } from "@/components/use-cases/parts";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import { allUseCases } from "@/lib/use-cases";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "useCasePage.index.meta");
  return pageMetadata({ locale, path: "/use-cases", title: t("title"), description: t("description") });
}

export default async function UseCasesIndex() {
  const tr = await getT();
  const t = tr.sub("useCasePage");
  return (
    <>
      {/* Hero */}
      <section className="bg-paper">
        <div className="container-wide pb-16 pt-16 text-center sm:pt-24 lg:pb-24 lg:pt-32">
          <div className="animate-rise mx-auto flex max-w-[880px] flex-col items-center">
            <h1 className="display-1">{t("index.title")}</h1>
            <p className="lead mt-6 max-w-[640px]">{t("index.lead")}</p>
            <div className="mt-9 flex flex-wrap justify-center gap-3">
              <PillLink href="https://app.tavix.dev/sign-up" size="lg">{t("cta.getTuti")}</PillLink>
              <PillLink href="/downloads" variant="secondary" size="lg" chevron>{t("cta.download")}</PillLink>
            </div>
          </div>
        </div>
      </section>

      {/* All */}
      <Section tone="mist" id="all">
        <Reveal className="mx-auto max-w-[760px] text-center">
          <h2 className="display-2">{t("index.pick")}</h2>
          <p className="lead mt-5">{t("index.pickLead")}</p>
        </Reveal>
        <ul className="mt-12 grid gap-4 sm:grid-cols-2 sm:gap-5 lg:mt-16 lg:grid-cols-3">
          {allUseCases(tr).map((uc, i) => (
            <Reveal as="li" key={uc.slug} index={i % 3}><UseCaseCard uc={uc} tone="paper" /></Reveal>
          ))}
          <Reveal as="li" index={1} className="sm:col-span-2 lg:col-span-2">
            <div className="flex h-full flex-col justify-center rounded-[28px] border border-dashed border-line p-6 sm:p-7">
              <p className="text-[15px] font-semibold text-muted">{t("index.next")}</p>
              <p className="mt-2 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{t("index.nextList")}</p>
              <Link href="/integrations#soon" className="link-more mt-4 text-[15px]"><span>{t("index.nextLink")}</span><Chevron /></Link>
            </div>
          </Reveal>
        </ul>
      </Section>

      {/* CTA */}
      <Section tight>
        <Reveal>
          <CtaBand
            title={t("index.ctaTitle")}
            lead={t("cta.free")}
            primary={{ href: "https://app.tavix.dev/sign-up", label: t("cta.getTuti") }}
            secondary={{ href: "/downloads", label: t("cta.download") }}
          />
        </Reveal>
      </Section>
    </>
  );
}
