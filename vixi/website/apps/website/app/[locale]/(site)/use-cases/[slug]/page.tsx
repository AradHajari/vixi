import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import { notFound } from "next/navigation";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { AppGlyph, APPS, appName, appNote, Chevron, PillLink, PrismGlow, Reveal, Section, SectionHeading } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { WorkStrip } from "@/components/pages/work-strip";
import { Faq } from "@/components/pages/faq";
import { JsonLd, breadcrumbLd } from "@/components/seo/json-ld";
import { CtaBand, Mark, ShieldIcon, StatusBadge, UseCaseCard } from "@/components/use-cases/parts";
import { PromptList } from "@/components/use-cases/prompt-list";
import { galleryFor } from "@/components/demos/usage";
import { DemoShowcase } from "@/components/demos/lazy";
import { getUseCase, USE_CASE_SLUGS } from "@/lib/use-cases";
import { pageMetadata } from "@/lib/i18n/metadata";
import { localeSlugParams } from "@vixi/ui/lib/i18n/config";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";
import type { MascotPose } from "@vixi/ui/lib/brand";

type Props = { params: Promise<{ locale: string; slug: string }> };

/** Optical size per pose, so every hero Vixi carries the same visual weight in its 280 px box (measured from alpha area). */
const POSE_SCALE: Partial<Record<MascotPose, number>> = {
  code: 1.04, mail: 1.07, calendar: 1.04, chat: 1.04, travel: 1.1, pay: 0.95, branch: 0.88, memory: 1.02, devices: 1.1, shop: 1.08,
};

export const dynamicParams = false;

export function generateStaticParams() {
  return localeSlugParams("slug", USE_CASE_SLUGS);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const locale = await paramLocale(params);
  const uc = getUseCase(slug, await getTranslator(locale));
  if (!uc) return {};
  return pageMetadata({ locale, path: `/use-cases/${uc.slug}`, title: uc.meta.title, description: uc.meta.description, ogTitle: `${uc.ogTitle ?? uc.headline} · Vixi AI` });
}

export default async function UseCasePage({ params }: Props) {
  const { slug } = await params;
  const tr = await getTranslator(await paramLocale(params));
  const t = tr.sub("useCasePage");
  const uc = getUseCase(slug, tr);
  if (!uc) notFound();
  const soon = uc.status === "soon";
  const related = uc.related.map((s) => getUseCase(s, tr)!).filter(Boolean);
  const locale = await paramLocale(params);

  return (
    <>
      <JsonLd data={breadcrumbLd(locale, [["Vixi AI", "/"], [tr("nav.useCases.label"), "/use-cases"], [uc.title, `/use-cases/${slug}`]])} />
      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-4 pb-16 pt-12 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-16 lg:pb-28 lg:pt-28">
          <div className="animate-rise">
            <p className="mb-4 flex items-center gap-3">
              <Link href="/use-cases" className="eyebrow hover:underline hover:underline-offset-4">{uc.title}</Link>
              {soon && <StatusBadge status="soon" />}
            </p>
            <h1 className="display-1">{uc.headline.split(/(?<=[.。]) ?(?=\S)/).map((part, i) => <span key={i} className="lg:block">{i > 0 && " "}{part}</span>)}</h1>
            <p className="lead mt-6 max-w-[620px]">{uc.subhead}</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <PillLink href="https://app.tavix.dev/sign-up" size="lg">{t("cta.getTuti")}</PillLink>
              <a href="#demo" className="btn-pill btn-pill-secondary btn-pill-lg">{t("detail.seeItWork")}<Chevron className="ms-0.5 rotate-90 rtl:-rotate-90" /></a>
            </div>
          </div>
          <div className="relative order-first mx-auto flex size-[168px] items-center justify-center sm:size-[220px] lg:order-none lg:size-[280px]">
            <PrismGlow size="72%" blur={70} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-70" />
            <div className="relative size-full" style={{ transform: `scale(${POSE_SCALE[uc.pose] ?? 1})` }}>
              <Mascot pose={uc.pose} size={280} priority float className="size-full object-contain" sizes="(min-width: 1024px) 280px, 220px" />
            </div>
          </div>
        </div>
      </section>

      {/* Demo */}
      <Section tone="mist" id="demo">
        <Reveal>
          <SectionHeading title={soon ? t("detail.preview") : t("detail.seeIt")} />
        </Reveal>
        <div className="mt-10 lg:mt-12"><DemoShowcase scenarios={galleryFor(uc.slug)} labels="scenario" details responsive /></div>
      </Section>

      {/* What Vixi does / what you approve */}
      <Section id="before-after">
        <Reveal><SectionHeading title={t("detail.does")} /></Reveal>
        <div className="mt-12 grid gap-5 lg:mt-16 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <Reveal index={1} inner className="rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-10">
            <h3 className="text-[15px] font-semibold tracking-[-0.005em] text-iris">{t("detail.stepByStep")}</h3>
            <ul className="mt-6 space-y-5">
              {uc.does.map((t) => (
                <li key={t} className="flex gap-3 text-[17px] leading-[1.45] text-ink sm:text-[18px]"><Mark kind="check" /><span>{t}</span></li>
              ))}
            </ul>
          </Reveal>
          <Reveal index={2} inner className="rounded-[28px] bg-mist p-7 sm:p-10">
            <h3 className="text-[15px] font-semibold tracking-[-0.005em] text-muted">{uc.you.title}</h3>
            <ul className="mt-6 space-y-5">
              {uc.you.items.map((t) => (
                <li key={t} className="flex gap-3 text-[17px] leading-[1.45] text-ink sm:text-[18px]"><Mark kind="check" /><span>{t}</span></li>
              ))}
            </ul>
          </Reveal>
        </div>
      </Section>

      {/* Steps */}
      <Section tone="mist" id="how">
        <Reveal><SectionHeading title={t("detail.how")} /></Reveal>
        <ol className="mt-12 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:mt-16 lg:grid-cols-4">
          {uc.steps.map((s, i) => (
            <Reveal as="li" key={s.title} index={i} className="border-t border-line pt-6">
              <span className="font-display text-[15px] font-semibold tabular-nums text-iris" aria-hidden>{String(i + 1).padStart(2, "0")}</span>
              <h3 className="mt-3 font-display text-[21px] font-semibold leading-tight tracking-[-0.02em] text-ink">
                <span className="sr-only">{t("detail.stepSr", { n: i + 1 })}</span>{s.title}
              </h3>
              <p className="mt-2 text-[16px] leading-relaxed text-muted">{s.body}</p>
            </Reveal>
          ))}
        </ol>
      </Section>

      {/* Prompts */}
      <Section id="try" tight>
        <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-20">
          <Reveal className="lg:sticky lg:top-28">
            <h2 className="display-2">{t("detail.ask")}</h2>
            <p className="lead mt-5 max-w-[440px]">{soon ? t("detail.askSoon") : t("detail.askLead")}</p>
          </Reveal>
          <Reveal index={2}><PromptList prompts={uc.prompts} /></Reveal>
        </div>
      </Section>

      {/* Apps + safety */}
      <Section tone="mist" id="apps" tight>
        <div className="grid gap-5 lg:grid-cols-2">
          <Reveal inner className="flex flex-col rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-10">
            <h2 className="display-3">{t("detail.worksWith")}</h2>
            <ul className="mt-7 grid gap-1">
              {uc.apps.map((id) => {
                const a = { ...APPS[id], name: appName(tr, id), note: appNote(tr, id) };
                return (
                  <li key={id}>
                    <Link href={`/integrations#${id}`} className="-mx-3 flex items-center gap-4 rounded-2xl px-3 py-2.5 transition-colors hover:bg-mist">
                      <AppGlyph app={id} size={40} decorative />
                      <span className="flex-1 text-[17px] font-medium tracking-[-0.01em] text-ink">{a.name}</span>
                      {a.status === "soon" ? <Badge tone="soon" className="max-sm:hidden" /> : <span className="hidden text-[13px] text-muted sm:inline">{a.note ?? ""}</span>}
                      <Chevron className="text-muted" />
                    </Link>
                  </li>
                );
              })}
            </ul>
            <Link href="/integrations" className="link-more mt-auto pt-6 text-[16px]"><span>{t("detail.allIntegrations")}</span><Chevron /></Link>
          </Reveal>
          <Reveal index={2} inner className="flex flex-col rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-10">
            <span className="icon-tile icon-tile-soft inline-flex size-10 items-center justify-center rounded-xl bg-mist text-ink"><ShieldIcon className="size-5 [color:inherit]!" /></span>
            <h2 className="display-3 mt-6">{uc.safety.title}</h2>
            <p className="mt-3 text-[17px] leading-relaxed text-muted">{uc.safety.body}</p>
            <Link href="/security" className="link-more mt-auto pt-6 text-[16px]"><span>{t("detail.safe")}</span><Chevron /></Link>
          </Reveal>
        </div>
      </Section>

      {/* FAQ */}
      <Section container="text" id="faq">
        <h2 className="display-2 mb-10 text-center sm:mb-14">{t("detail.faq")}</h2>
        <Faq items={uc.faqs} />
      </Section>

      {/* Related */}
      <Section tone="mist" id="related">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 className="display-2">{t("detail.related")}</h2>
          <Link href="/use-cases" className="link-more text-[17px]"><span>{t("detail.allFeatures")}</span><Chevron /></Link>
        </div>
        <ul className="mt-10 grid gap-5 md:grid-cols-3 lg:mt-14">
          {related.map((r, i) => (
            <Reveal as="li" key={r.slug} index={i}><UseCaseCard uc={r} tone="paper" /></Reveal>
          ))}
        </ul>
      </Section>

      {!soon && <WorkStrip />}

      {/* CTA */}
      <Section tight>
        <Reveal>
          {soon ? (
            <CtaBand
              title={t("detail.soonTitle")}
              lead={t("detail.soonLead", { feature: uc.title })}
              primary={{ href: "https://app.tavix.dev/sign-up", label: t("cta.getTuti") }}
              secondary={{ href: "/use-cases", label: t("detail.today") }}
            />
          ) : (
            <CtaBand
              title={tr("brand.tagline")}
              lead={t("cta.free")}
              primary={{ href: "https://app.tavix.dev/sign-up", label: t("cta.getTuti") }}
              secondary={{ href: "/downloads", label: t("cta.download") }}
            />
          )}
        </Reveal>
      </Section>
    </>
  );
}
