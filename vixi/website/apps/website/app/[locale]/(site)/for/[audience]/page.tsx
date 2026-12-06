import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import { notFound } from "next/navigation";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { Chevron, PillLink, PrismGlow, Reveal, Section, SectionHeading } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { Faq } from "@/components/pages/faq";
import { galleryFor } from "@/components/demos/usage";
import { DemoShowcase } from "@/components/demos/lazy";
import { JsonLd, breadcrumbLd } from "@/components/seo/json-ld";

import { CtaBand, UseCaseCard } from "@/components/use-cases/parts";
import { UseCaseIcon } from "@/components/use-cases/use-case-icon";
import { AUDIENCE_PAGES, audienceHref, audienceLinks, getAudience } from "@/lib/audiences";
import { pageMetadata } from "@/lib/i18n/metadata";
import { localeSlugParams } from "@vixi/ui/lib/i18n/config";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";
import { hrefForUseCase } from "@vixi/ui/lib/brand";
import { getUseCase } from "@/lib/use-cases";

type Props = { params: Promise<{ locale: string; audience: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  // students and teachers have their own routes (app/[locale]/(site)/for/students|teachers, lib/edu.ts)
  return localeSlugParams("audience", AUDIENCE_PAGES.map((a) => a.slug));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = await paramLocale(params);
  const a = getAudience((await params).audience, await getTranslator(locale));
  if (!a) return {};
  return pageMetadata({ locale, path: audienceHref(a.slug), title: a.meta.title, description: a.meta.description });
}

/**
 * `/for/<audience>`: a campaign page for one kind of person. Hero (what Vixi does for them, in one sentence),
 * the four features that matter most to them with a real example each, a gallery of every demo that fits them, related use cases, a short FAQ and a CTA.
 */
export default async function AudiencePage({ params }: Props) {
  const tr = await getTranslator(await paramLocale(params));
  const t = tr.sub("audiencePage");
  const a = getAudience((await params).audience, tr);
  if (!a) notFound();
  const related = a.related.map((s) => getUseCase(s, tr)!).filter(Boolean);
  const others = audienceLinks(tr).filter((x) => x.slug !== a.slug);
  const locale = await paramLocale(params);

  return (
    <>
      <JsonLd data={breadcrumbLd(locale, [["Vixi AI", "/"], [tr(`audiences.${a.slug}.label`), `/for/${a.slug}`]])} />
      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-4 pb-16 pt-12 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-16 lg:pb-28 lg:pt-28">
          <div className="animate-rise">
            <p className="eyebrow mb-4">{a.eyebrow}</p>
            <h1 className="display-1 max-w-[16ch]">{a.headline}</h1>
            <p className="lead mt-6 max-w-[640px]">{a.subhead}</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <PillLink href="https://app.tavix.dev/sign-up" size="lg">{t("getTuti")}</PillLink>
              <a href="#demo" className="btn-pill btn-pill-secondary btn-pill-lg">{t("seeItWork")}<Chevron className="ms-0.5 rotate-90 rtl:-rotate-90" /></a>
            </div>
          </div>
          <div className="animate-fade relative order-first mx-auto flex size-[168px] items-center justify-center sm:size-[220px] lg:order-none lg:size-[280px]">
            <PrismGlow size="72%" blur={70} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-70" />
            <Mascot pose={a.pose} size={280} priority float className="relative size-full object-contain" sizes="(min-width: 1024px) 280px, 220px" />
          </div>
        </div>
      </section>

      {/* Features */}
      <Section tone="mist" id="features">
        <Reveal><SectionHeading title={t("features.title")} lead={t("features.lead")} /></Reveal>
        <ul className="mt-12 grid gap-5 md:grid-cols-2 lg:mt-16">
          {a.features.map((f, i) => (
            <Reveal as="li" key={f.title} index={i % 2}>
              <Link href={hrefForUseCase(f.useCase)} className="card-lift group flex h-full items-start gap-4 rounded-[28px] bg-paper p-7 ring-1 ring-line sm:gap-5 sm:p-9">
                <UseCaseIcon slug={f.useCase} />
                <div className="flex min-w-0 flex-1 flex-col self-stretch">
                  <h3 className="pt-[5px] font-display text-[23px] font-semibold leading-[30px] tracking-[-0.02em] text-ink">{f.title}</h3>
                  <p className="mt-2.5 text-[17px] leading-relaxed text-muted">{f.body}</p>
                  <p className="mt-6 rounded-2xl bg-mist px-4 py-3 text-[15px] leading-snug text-ink">
                    <span className="sr-only">{t("features.exampleSr")}</span>{t("quote", { text: f.example })}
                  </p>
                  <span className="link-more mt-auto self-start pt-6 text-[15px]" aria-hidden><span>{t("features.seeHow")}</span><Chevron /></span>
                </div>
              </Link>
            </Reveal>
          ))}
        </ul>
      </Section>

      {/* Demo */}
      <Section id="demo">
        <Reveal>
          <SectionHeading title={t("demo")} />
        </Reveal>
        <div className="mt-10 lg:mt-12"><DemoShowcase scenarios={galleryFor(a.slug)} labels="scenario" details responsive /></div>
      </Section>

      {/* Related use cases */}
      <Section tone="mist" id="related">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 className="display-2">{t("related")}</h2>
          <Link href="/use-cases" className="link-more text-[17px]"><span>{t("allUseCases")}</span><Chevron /></Link>
        </div>
        <ul className="mt-10 grid gap-5 md:grid-cols-3 lg:mt-14">
          {related.map((r, i) => (
            <Reveal as="li" key={r.slug} index={i}><UseCaseCard uc={r} tone="paper" /></Reveal>
          ))}
        </ul>
      </Section>

      {/* Coming next (Founders → Vixi AI for Work) */}
      {a.next && (
        <Section tight id="next" className="pb-0 sm:pb-0">
          <Reveal>
            <Link href={a.next.href} className="card-lift group flex flex-col items-start gap-5 rounded-[28px] bg-mist p-7 sm:flex-row sm:items-center sm:gap-8 sm:p-9">
              <div className="min-w-0 flex-1">
                <Badge tone="soon">{tr("teams.badge")}</Badge>
                <h2 className="mt-4 font-display text-[clamp(24px,2.4vw,30px)] font-semibold leading-tight tracking-[-0.024em] text-ink">{a.next.title}</h2>
                <p className="mt-2 max-w-[560px] text-[17px] leading-relaxed text-muted">{a.next.body}</p>
              </div>
              <span className="link-more shrink-0 text-[16px]" aria-hidden><span>{a.next.cta}</span><Chevron /></span>
            </Link>
          </Reveal>
        </Section>
      )}

      {/* FAQ */}
      <Section container="text" id="faq">
        <h2 className="display-2 mb-10 text-center sm:mb-14">{t("faq")}</h2>
        <Faq items={a.faqs} />
      </Section>

      {/* CTA */}
      <Section tone="mist" tight>
        <Reveal>
          <CtaBand
            title={tr("brand.tagline")}
            lead={t("ctaLead")}
            primary={{ href: "https://app.tavix.dev/sign-up", label: t("getTuti") }}
            secondary={{ href: "/downloads", label: t("download") }}
          />
        </Reveal>
        <nav aria-label={t("othersLabel")} className="mt-14 flex flex-wrap items-center justify-center gap-x-2 gap-y-2 text-[14px] text-muted">
          <span className="me-1">{t("alsoFor")}</span>
          {others.map((o) => (
            <Link key={o.slug} href={audienceHref(o.slug)} className="rounded-full bg-paper px-3.5 py-1.5 text-ink ring-1 ring-line transition-colors duration-200 hover:bg-cloud">{o.label}</Link>
          ))}
        </nav>
      </Section>
    </>
  );
}
