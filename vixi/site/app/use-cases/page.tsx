import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Chevron, PillLink, Section } from "@/components/marketing/section";
import { Reveal } from "@/components/marketing/reveal";
import { CtaBand, UseCaseCard } from "@/components/use-cases/parts";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { SIGN_UP_URL } from "@/lib/site";
import { USE_CASES } from "@/lib/use-cases";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("useCases.index.meta");
  return pageMetadata({ path: "/use-cases", title: t("title"), description: t("description") });
}

export default async function UseCasesIndex() {
  const t = await getTranslations("useCases");
  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: "Vixi AI", path: "/" }, { name: t("detail.breadcrumb"), path: "/use-cases" }])} />
      <section className="bg-paper">
        <div className="container-wide pb-16 pt-16 text-center sm:pt-24 lg:pb-24 lg:pt-32">
          <div className="animate-rise mx-auto flex max-w-[880px] flex-col items-center">
            <h1 className="display-1">{t("index.title")}</h1>
            <p className="lead mt-6 max-w-[640px]">{t("index.lead")}</p>
            <div className="mt-9 flex flex-wrap justify-center gap-3">
              <PillLink href={SIGN_UP_URL} size="lg">{t("cta.getVixi")}</PillLink>
              <PillLink href="/downloads" variant="secondary" size="lg" chevron>{t("cta.download")}</PillLink>
            </div>
          </div>
        </div>
      </section>

      <Section tone="mist" id="all">
        <Reveal className="mx-auto max-w-[760px] text-center">
          <h2 className="display-2">{t("index.pick")}</h2>
          <p className="lead mt-5">{t("index.pickLead")}</p>
        </Reveal>
        <ul className="mt-12 grid gap-4 sm:grid-cols-2 sm:gap-5 lg:mt-16 lg:grid-cols-3">
          {USE_CASES.map((u, i) => (
            <Reveal as="li" key={u.slug} index={i % 3}>
              <UseCaseCard
                slug={u.slug}
                icon={u.icon}
                title={t(`items.${u.slug}.title`)}
                short={t(`items.${u.slug}.short`)}
                seeHow={t("index.seeHow")}
                soon={u.status === "soon" ? t("soon") : undefined}
              />
            </Reveal>
          ))}
          <Reveal as="li" index={1} className="sm:col-span-2">
            <div className="flex h-full flex-col justify-center rounded-[28px] border border-dashed border-line p-6 sm:p-7">
              <p className="text-[15px] font-semibold text-muted">{t("index.next")}</p>
              <p className="mt-2 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{t("index.nextList")}</p>
              <Link href="/integrations" className="link-more mt-4 text-[15px]"><span>{t("index.nextLink")}</span><Chevron /></Link>
            </div>
          </Reveal>
        </ul>
      </Section>

      <Section tight>
        <Reveal>
          <CtaBand
            title={t("index.ctaTitle")}
            lead={t("cta.free")}
            primary={{ href: SIGN_UP_URL, label: t("cta.getVixi") }}
            secondary={{ href: "/downloads", label: t("cta.download") }}
          />
        </Reveal>
      </Section>
    </>
  );
}
