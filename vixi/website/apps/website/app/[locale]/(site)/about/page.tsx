import type { Metadata } from "next";
import Link from "@vixi/ui/components/i18n/link";
import { TavixMark } from "@vixi/ui/components/brand/logo";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { WorkStrip } from "@/components/pages/work-strip";
import { PillLink, PrismGlow, Reveal, Section, SectionHeading } from "@/components/marketing";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "about.meta");
  return pageMetadata({ locale, path: "/about", title: t("title"), description: t("description") });
}

export default async function About() {
  const t = await getT("about");
  const principles = t.raw<Array<{ title: string; body: string }>>("principles.items");
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-text flex flex-col items-center pb-20 pt-14 text-center sm:pt-20 lg:pb-28 lg:pt-24">
          <div className="relative mb-6 flex size-[160px] items-center justify-center sm:size-[190px]">
            <PrismGlow size="80%" className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="hello2" size={190} priority float className="relative h-auto w-full" sizes="190px" />
          </div>
          <p className="eyebrow mb-4 animate-rise">{t("hero.eyebrow")}</p>
          <h1 className="display-1 animate-rise">{t("hero.title")}</h1>
          <p className="lead mt-6 max-w-[700px] animate-rise">{t("hero.lead")}</p>
        </div>
      </section>

      {/* Story */}
      <Section tone="mist" container="text">
        <Reveal className="max-w-[760px]">
          <h2 className="display-2">{t("story.title")}</h2>
          <div className="body-lg mt-8 space-y-5 text-muted">
            {t.raw<string[]>("story.paragraphs").map((x) => <p key={x}>{x}</p>)}
            <p className="text-ink">{t.rich("story.names", { b: (c) => <strong className="font-semibold">{c}</strong> })}</p>
          </div>
        </Reveal>
      </Section>

      {/* The name */}
      <Section>
        <Reveal><SectionHeading title={t("name.title")} lead={t("name.lead")} /></Reveal>
        <div className="mt-14 grid gap-5 md:grid-cols-2 lg:mt-20">
          <Reveal index={1} inner className="media-card flex flex-col p-8 sm:p-12">
            <p className="text-[14px] font-medium text-muted">{t("name.italian.language")}</p>
            <p className="mt-3 font-display text-[clamp(56px,7vw,88px)] font-semibold leading-none tracking-[-0.045em] text-ink">X</p>
            <p className="mt-2 text-[17px] italic text-muted">{t("name.italian.meaning")}</p>
            <p className="body-lg mt-8 text-muted">{t.rich("name.italian.body", { em: (c) => <em className="not-italic text-ink">{c}</em> })}</p>
          </Reveal>
          <Reveal index={2} inner className="media-card flex flex-col p-8 sm:p-12">
            <p className="text-[14px] font-medium text-muted">{t("name.persian.language")}</p>
            <p className="mt-3 flex items-baseline gap-4 font-display text-[clamp(56px,7vw,88px)] font-semibold leading-none tracking-[-0.045em] text-ink">
              vixi
            </p>
            <p className="mt-2 text-[17px] italic text-muted">{t("name.persian.meaning")}</p>
            <p className="body-lg mt-8 text-muted">{t.rich("name.persian.body", { em: (c) => <em className="not-italic text-ink">{c}</em> })}</p>
          </Reveal>
        </div>
      </Section>

      {/* The mascot */}
      <Section tone="ink" className="overflow-hidden">
        <div className="grid items-center gap-14 lg:grid-cols-2 lg:gap-20">
          <Reveal className="max-w-[520px]">
            <h2 className="display-2 max-w-[16ch] text-balance">{t("mascot.title")}</h2>
            <p className="body-lg mt-6 text-muted">{t("mascot.body")}</p>
          </Reveal>
          <Reveal index={2} className="relative">
            <div className="relative mx-auto flex max-w-[520px] items-center justify-center gap-6 rounded-[34px] bg-mist px-6 py-14 ring-1 ring-line sm:gap-12 sm:px-10">
              <div className="relative flex flex-col items-center gap-3">
                <div className="flex h-[120px] items-center sm:h-[150px]"><TavixMark size={92} className="text-ink" title={t("mascot.symbol")} /></div>
                <span className="text-[13px] font-medium text-muted">Vixi AI</span>
              </div>
              <span aria-hidden className="relative -mt-8 text-[28px] font-light text-muted">+</span>
              <div className="relative flex flex-col items-center gap-3">
                <div className="flex h-[120px] items-center sm:h-[150px]"><Mascot pose="wave" size={150} className="h-auto w-[120px] sm:w-[150px]" /></div>
                <span className="text-[13px] font-medium text-muted">Vixi</span>
              </div>
            </div>
          </Reveal>
        </div>
      </Section>

      {/* Principles */}
      <Section tone="mist">
        <Reveal><SectionHeading title={t("principles.title")} /></Reveal>
        <ol className="mt-14 grid gap-5 sm:grid-cols-2 lg:mt-20">
          {principles.map(({ title, body }, i) => (
            <Reveal as="li" key={title} index={i} inner className="rounded-[28px] bg-paper p-8 ring-1 ring-line sm:p-10">
              <span className="font-display text-[15px] font-semibold tabular-nums tracking-[-0.01em] text-muted">{String(i + 1).padStart(2, "0")}</span>
              <h3 className="mt-4 text-balance font-display text-[clamp(24px,2.3vw,30px)] font-semibold leading-[1.12] tracking-[-0.024em] text-ink">{title}</h3>
              <p className="mt-3 text-[16.5px] leading-relaxed text-muted">{body}</p>
            </Reveal>
          ))}
        </ol>
      </Section>

      <WorkStrip variant="about" />

      {/* Beta + contact */}
      <Section container="text">
        <Reveal className="flex flex-col items-center text-center">
          <h2 className="display-2">{t("beta.title")}</h2>
          <p className="lead mt-5 max-w-[640px]">{t("beta.lead")}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <PillLink href="https://app.tavix.dev/sign-up" size="lg">{t("beta.cta")}</PillLink>
            <PillLink href="/docs/faq" variant="secondary" size="lg" chevron>{t("beta.faq")}</PillLink>
          </div>
          <p className="mt-8 text-[15px] text-muted">{t.rich("beta.contact", { faq: (c) => <Link href="/docs/faq" className="text-iris underline underline-offset-2">{c}</Link>, press: (c) => <Link href="/brand" className="text-iris underline underline-offset-2">{c}</Link> })}</p>
        </Reveal>
      </Section>
    </>
  );
}
