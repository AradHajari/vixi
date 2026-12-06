import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Mascot, PrismGlow } from "@/components/brand/mascot";
import { Chevron, PillLink, Section, SectionHeading } from "@/components/marketing/section";
import { Reveal } from "@/components/marketing/reveal";
import { Faq } from "@/components/marketing/faq";
import { Icon, type IconName } from "@/components/marketing/icons";
import { UseCaseDemo } from "@/components/demos/use-case-demo";
import { CheckMark, CtaBand, RELATED, SoonBadge, UseCaseCard } from "@/components/use-cases/parts";
import { PromptList } from "@/components/use-cases/prompt-list";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { SIGN_UP_URL } from "@/lib/site";
import { USE_CASES, USE_CASE_SLUGS, hrefForUseCase, type UseCaseSlug } from "@/lib/use-cases";

type Props = { params: Promise<{ slug: string }> };
type Step = { title: string; body: string };
type App = { name: string; note: string; icon: IconName };
type FaqRow = { q: string; a: string };

export const dynamicParams = false;
export function generateStaticParams() {
  return USE_CASE_SLUGS.map((slug) => ({ slug }));
}

const find = (slug: string) => USE_CASES.find((u) => u.slug === slug);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  if (!find(slug)) return {};
  const t = await getTranslations(`useCases.items.${slug}.meta`);
  return pageMetadata({ path: hrefForUseCase(slug as UseCaseSlug), title: t("title"), description: t("description") });
}

export default async function UseCasePage({ params }: Props) {
  const { slug } = await params;
  const uc = find(slug);
  if (!uc) notFound();
  const t = await getTranslations("useCases");
  const i = (k: string) => t(`items.${uc.slug}.${k}`);
  const raw = <T,>(k: string) => t.raw(`items.${uc.slug}.${k}`) as T;
  const soon = uc.status === "soon";
  const title = i("title");
  const headline = i("headline").split(/(?<=\.) (?=\S)/);

  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: "Vixi AI", path: "/" }, { name: t("detail.breadcrumb"), path: "/use-cases" }, { name: title, path: hrefForUseCase(uc.slug) }])} />

      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-4 pb-16 pt-12 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-16 lg:pb-28 lg:pt-28">
          <div className="animate-rise">
            <p className="mb-4 flex items-center gap-3">
              <Link href="/use-cases" className="eyebrow hover:underline hover:underline-offset-4">{title}</Link>
              {soon && <SoonBadge label={t("soon")} />}
            </p>
            <h1 className="display-1">{headline.map((part, n) => <span key={n} className="lg:block">{n > 0 && " "}{part}</span>)}</h1>
            <p className="lead mt-6 max-w-[620px]">{i("subhead")}</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <PillLink href={SIGN_UP_URL} size="lg">{t("cta.getVixi")}</PillLink>
              <a href="#demo" className="btn-pill btn-pill-secondary btn-pill-lg">{t("detail.seeItWork")}<Chevron dir="down" className="ms-0.5" /></a>
            </div>
          </div>
          <div className="relative order-first mx-auto flex size-[168px] items-center justify-center sm:size-[220px] lg:order-none lg:size-[280px]">
            <PrismGlow size={240} blur={70} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose={uc.pose} size={280} priority float className="relative size-full object-contain" />
          </div>
        </div>
      </section>

      <Section tone="mist" id="demo">
        <Reveal><SectionHeading title={soon ? t("detail.preview") : t("detail.seeIt")} /></Reveal>
        <div className="mt-10 lg:mt-12">
          <UseCaseDemo slug={uc.slug} />
          <div className="mt-6 flex flex-col items-center gap-3 text-center">
            <p className="max-w-full rounded-full bg-paper px-4 py-2 text-[15px] text-ink ring-1 ring-line sm:text-[16px]">“{i("demoPrompt")}”</p>
            <p className="max-w-[620px] text-[15px] leading-relaxed text-muted sm:text-[16px]">{i("demoCaption")}</p>
          </div>
        </div>
      </Section>

      <Section id="what">
        <Reveal><SectionHeading title={t("detail.does")} /></Reveal>
        <div className="mt-12 grid gap-5 lg:mt-16 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <Reveal index={1} inner className="rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-10">
            <h3 className="text-[15px] font-semibold tracking-[-0.005em] text-iris-ink dark:text-iris">{t("detail.stepByStep")}</h3>
            <ul className="mt-6 space-y-5">
              {raw<string[]>("does").map((s) => (
                <li key={s} className="flex gap-3 text-[17px] leading-[1.45] text-ink sm:text-[18px]"><CheckMark /><span>{s}</span></li>
              ))}
            </ul>
          </Reveal>
          <Reveal index={2} inner className="rounded-[28px] bg-mist p-7 sm:p-10">
            <h3 className="text-[15px] font-semibold tracking-[-0.005em] text-muted">{i("you.title")}</h3>
            <ul className="mt-6 space-y-5">
              {raw<string[]>("you.items").map((s) => (
                <li key={s} className="flex gap-3 text-[17px] leading-[1.45] text-ink sm:text-[18px]"><CheckMark /><span>{s}</span></li>
              ))}
            </ul>
          </Reveal>
        </div>
      </Section>

      <Section tone="mist" id="how">
        <Reveal><SectionHeading title={t("detail.how")} /></Reveal>
        <ol className="mt-12 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:mt-16 lg:grid-cols-4">
          {raw<Step[]>("steps").map((s, n) => (
            <Reveal as="li" key={s.title} index={n} className="border-t border-line pt-6">
              <span className="font-display text-[15px] font-semibold tabular-nums text-iris-ink dark:text-iris" aria-hidden>{String(n + 1).padStart(2, "0")}</span>
              <h3 className="mt-3 font-display text-[21px] font-semibold leading-tight tracking-[-0.02em] text-ink">
                <span className="sr-only">{t("detail.stepSr", { n: n + 1 })}</span>{s.title}
              </h3>
              <p className="mt-2 text-[16px] leading-relaxed text-muted">{s.body}</p>
            </Reveal>
          ))}
        </ol>
      </Section>

      <Section id="try" tight>
        <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-20">
          <Reveal className="lg:sticky lg:top-28">
            <h2 className="display-2">{t("detail.ask")}</h2>
            <p className="lead mt-5 max-w-[440px]">{soon ? t("detail.askSoon") : t("detail.askLead")}</p>
          </Reveal>
          <Reveal index={2}>
            <PromptList prompts={raw<string[]>("prompts")} copy={t("detail.copy")} copied={t("detail.copied")} copyLabel={t.raw("detail.copyPrompt") as string} />
          </Reveal>
        </div>
      </Section>

      <Section tone="mist" id="apps" tight>
        <div className="grid gap-5 lg:grid-cols-2">
          <Reveal inner className="flex flex-col rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-10">
            <h2 className="display-3">{t("detail.worksWith")}</h2>
            <ul className="mt-7 grid gap-1">
              {raw<App[]>("apps").map((a) => (
                <li key={a.name}>
                  <Link href="/integrations" className="-mx-3 flex items-center gap-4 rounded-2xl px-3 py-2.5 transition-colors hover:bg-mist">
                    <span className="icon-tile size-10 rounded-[12px] bg-mist text-ink"><Icon name={a.icon} className="size-[18px]" /></span>
                    <span className="flex-1 text-[17px] font-medium tracking-[-0.01em] text-ink">{a.name}</span>
                    <span className="hidden text-[13px] text-muted sm:inline">{a.note}</span>
                    <Chevron className="text-muted" />
                  </Link>
                </li>
              ))}
            </ul>
            <Link href="/integrations" className="link-more mt-auto pt-6 text-[16px]"><span>{t("detail.allIntegrations")}</span><Chevron /></Link>
          </Reveal>
          <Reveal index={2} inner className="flex flex-col rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-10">
            <span className="icon-tile size-10 rounded-xl bg-mist text-ink"><Icon name="shield" className="size-5" /></span>
            <h2 className="display-3 mt-6">{i("safety.title")}</h2>
            <p className="mt-3 text-[17px] leading-relaxed text-muted">{i("safety.body")}</p>
            <Link href="/security" className="link-more mt-auto pt-6 text-[16px]"><span>{t("detail.safe")}</span><Chevron /></Link>
          </Reveal>
        </div>
      </Section>

      <Section container="text" id="faq">
        <h2 className="display-2 mb-10 text-center sm:mb-14">{t("detail.faq")}</h2>
        <Faq items={raw<FaqRow[]>("faqs")} />
      </Section>

      <Section tone="mist" id="related">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 className="display-2">{t("detail.related")}</h2>
          <Link href="/use-cases" className="link-more text-[17px]"><span>{t("detail.allUseCases")}</span><Chevron /></Link>
        </div>
        <ul className="mt-10 grid gap-5 md:grid-cols-3 lg:mt-14">
          {RELATED[uc.slug].map((s, n) => {
            const r = find(s)!;
            return (
              <Reveal as="li" key={s} index={n}>
                <UseCaseCard slug={s} icon={r.icon} title={t(`items.${s}.title`)} short={t(`items.${s}.short`)} seeHow={t("index.seeHow")} soon={r.status === "soon" ? t("soon") : undefined} />
              </Reveal>
            );
          })}
        </ul>
      </Section>

      <Section tight>
        <Reveal>
          <CtaBand
            title={soon ? t("detail.soonTitle") : t("index.ctaTitle")}
            lead={soon ? t("detail.soonLead", { feature: title }) : t("cta.free")}
            primary={{ href: SIGN_UP_URL, label: t("cta.getVixi") }}
            secondary={soon ? { href: "/use-cases", label: t("detail.today") } : { href: "/downloads", label: t("cta.download") }}
          >
            <div className="relative mb-6 flex size-[150px] items-center justify-center">
              <PrismGlow size={150} blur={50} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
              <Mascot pose={uc.pose} size={140} className="relative" />
            </div>
          </CtaBand>
        </Reveal>
      </Section>
    </>
  );
}
