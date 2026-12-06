import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, PillLink, Section, SectionHeading } from "@/components/marketing/section";
import { Mascot, PrismGlow } from "@/components/brand/mascot";
import { Mark } from "@/components/brand/logo";
import { JsonLd, breadcrumbLd, organizationLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { REPO_URL, SIGN_UP_URL, SUPPORT_EMAIL, UPSTREAM_AUTHOR, UPSTREAM_NAME, UPSTREAM_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.about.meta");
  return pageMetadata({ path: "/about", title: t("title"), description: t("description") });
}

type Item = { title: string; body: string };
const em = (c: React.ReactNode) => <em className="not-italic text-ink">{c}</em>;

export default async function AboutPage() {
  const t = await getTranslations("pages.about");
  const how = t.raw("how.items") as Item[];

  return (
    <>
      <JsonLd data={[organizationLd(), breadcrumbLd([{ name: "Vixi AI", path: "/" }, { name: t("meta.title"), path: "/about" }])]} />

      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-text flex flex-col items-center pb-20 pt-14 text-center sm:pt-20 lg:pb-28 lg:pt-24">
          <div className="relative mb-6 flex size-[160px] items-center justify-center sm:size-[190px]">
            <PrismGlow size={190} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="hello2" size={190} priority float className="relative h-auto w-full" />
          </div>
          <p className="eyebrow mb-4 animate-rise">{t("hero.eyebrow")}</p>
          <h1 className="display-1 max-w-[16ch] text-balance animate-rise">{t("hero.title")}</h1>
          <p className="lead mt-6 max-w-[700px] animate-rise">{t("hero.lead")}</p>
        </div>
      </section>

      {/* Story */}
      <Section tone="mist" container="text">
        <Reveal className="max-w-[760px]">
          <h2 className="display-2">{t("story.title")}</h2>
          <div className="body-lg mt-8 space-y-5 text-muted">
            {(t.raw("story.paragraphs") as string[]).map((p) => <p key={p}>{p}</p>)}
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
            <p lang="it" className="mt-3 font-display text-[clamp(56px,7vw,88px)] font-semibold leading-none tracking-[-0.045em] text-ink">{t("name.italian.word")}</p>
            <p className="mt-3 text-[17px] italic text-muted">{t("name.italian.meaning")}</p>
            <p className="body-lg mt-8 text-muted">{t.rich("name.italian.body", { em })}</p>
          </Reveal>
          <Reveal index={2} inner className="media-card flex flex-col p-8 sm:p-12">
            <p className="text-[14px] font-medium text-muted">{t("name.persian.language")}</p>
            <p className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-2 font-display text-[clamp(56px,7vw,88px)] font-semibold leading-none tracking-[-0.045em] text-ink">
              <span lang="fa" dir="rtl">{t("name.persian.word")}</span>
              <span className="text-[0.55em] font-medium tracking-[-0.02em] text-muted">{t("name.persian.latin")}</span>
            </p>
            <p className="mt-3 text-[17px] italic text-muted">{t("name.persian.meaning")}</p>
            <p className="body-lg mt-8 text-muted">{t.rich("name.persian.body", { em })}</p>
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
          <Reveal index={2}>
            <div className="mx-auto flex max-w-[520px] items-center justify-center gap-6 rounded-[34px] bg-mist px-6 py-14 ring-1 ring-line sm:gap-12 sm:px-10">
              <div className="flex flex-col items-center gap-3">
                <div className="flex h-[120px] items-center sm:h-[150px]"><Mark size={92} label={t("mascot.symbol")} /></div>
                <span className="text-[13px] font-medium text-muted">{t("mascot.company")}</span>
              </div>
              <span aria-hidden className="-mt-8 text-[28px] font-light text-muted">+</span>
              <div className="flex flex-col items-center gap-3">
                <div className="flex h-[120px] items-center sm:h-[150px]"><Mascot pose="wave" size={150} className="h-auto w-[120px] sm:w-[150px]" /></div>
                <span className="text-[13px] font-medium text-muted">{t("mascot.assistant")}</span>
              </div>
            </div>
          </Reveal>
        </div>
      </Section>

      {/* How Vixi works */}
      <Section tone="mist">
        <Reveal><SectionHeading title={t("how.title")} /></Reveal>
        <ol className="mt-14 grid gap-5 sm:grid-cols-2 lg:mt-20">
          {how.map((it, i) => (
            <Reveal as="li" key={it.title} index={i} inner className="rounded-[28px] bg-paper p-8 ring-1 ring-line sm:p-10">
              <span className="font-display text-[15px] font-semibold tabular-nums tracking-[-0.01em] text-muted">{String(i + 1).padStart(2, "0")}</span>
              <h3 className="mt-4 text-balance font-display text-[clamp(24px,2.3vw,30px)] font-semibold leading-[1.12] tracking-[-0.024em] text-ink">{it.title}</h3>
              <p className="mt-3 text-[16.5px] leading-relaxed text-muted">{it.body}</p>
            </Reveal>
          ))}
        </ol>
      </Section>

      {/* Built on open source */}
      <Section tight>
        <Reveal className="flex flex-col gap-4 rounded-[24px] bg-mist px-7 py-7 sm:flex-row sm:items-center sm:gap-10 sm:px-9">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-[19px] font-semibold tracking-[-0.015em] text-ink">{t("built.title")}</h2>
            <p className="mt-1.5 max-w-[720px] text-[15px] leading-relaxed text-muted">
              {t.rich("built.body", {
                upstream: () => <a href={UPSTREAM_URL} className="text-ink underline underline-offset-2">{UPSTREAM_NAME}</a>,
                author: UPSTREAM_AUTHOR,
              })}
            </p>
          </div>
          <LearnMore href={REPO_URL} className="shrink-0 text-[16px]">{t("built.code")}</LearnMore>
        </Reveal>
      </Section>

      {/* Closing */}
      <Section container="text">
        <Reveal className="flex flex-col items-center text-center">
          <div className="relative mb-6 flex size-[150px] items-center justify-center">
            <PrismGlow size={150} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="heart" size={150} float className="relative h-auto w-full" />
          </div>
          <h2 className="display-2">{t("cta.title")}</h2>
          <p className="lead mt-5 max-w-[640px]">{t("cta.lead")}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <PillLink href={SIGN_UP_URL} size="lg">{t("cta.primary")}</PillLink>
            <PillLink href="/docs" variant="secondary" size="lg" chevron>{t("cta.secondary")}</PillLink>
          </div>
          <p className="mt-8 text-[15px] text-muted">
            {t.rich("cta.contact", {
              email: () => <a href={`mailto:${SUPPORT_EMAIL}`} className="text-iris underline underline-offset-2">{SUPPORT_EMAIL}</a>,
              press: (c) => <Link href="/brand" className="text-iris underline underline-offset-2">{c}</Link>,
            })}
          </p>
        </Reveal>
      </Section>
    </>
  );
}
