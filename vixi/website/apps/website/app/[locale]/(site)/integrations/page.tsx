import type { Metadata } from "next";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { AppGlyph, LearnMore, PillLink, Reveal, Section } from "@/components/marketing";
import { IntegrationsBrowser } from "@/components/use-cases/integrations-browser";
import { INTEGRATIONS } from "@/components/use-cases/integrations-data";
import { WorkStrip } from "@/components/pages/work-strip";
import { CtaBand } from "@/components/use-cases/parts";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "integrations.meta");
  return pageMetadata({ locale, path: "/integrations", title: t("title"), description: t("description") });
}

/** Microsoft 365 is listed with its group but its setup is still pending, so it isn't counted as live. */
const liveCount = INTEGRATIONS.filter((i) => i.status === "live" && i.note !== "Setup pending").length;
const soonCount = INTEGRATIONS.filter((i) => i.status === "soon").length;

/** "How connecting works": icons in order; copy in integrations.how.items[]. */
const HOW_ICONS = [
  <path key="0" d="M5 12.5 9.5 17 19 7.5" />,
  <><rect x="5" y="10.5" width="14" height="10" rx="2.2" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>,
  <><circle cx="12" cy="12" r="8" /><path d="M8.5 15.5l7-7" /></>,
];

export default async function Integrations() {
  const t = await getT("integrations");
  const how = t.raw<Array<{ title: string; body: string }>>("how.items");
  return (
    <>
      {/* Hero */}
      <section className="bg-paper">
        <div className="container-wide pb-12 pt-16 text-center sm:pt-24 lg:pb-16 lg:pt-28">
          <div className="animate-rise mx-auto flex max-w-[880px] flex-col items-center">
            <h1 className="display-1">{t("hero.title")}</h1>
            <p className="lead mt-6 max-w-[620px]">{t("hero.lead")}</p>
            <p className="mt-6 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[15px] font-medium tracking-[-0.005em] text-muted">
              <span className="whitespace-nowrap text-ink">{t("hero.live", { count: liveCount })}</span>
              <span className="whitespace-nowrap before:me-4 before:text-faint before:content-['·']">{t("hero.soon", { count: soonCount })}</span>
              <span className="whitespace-nowrap max-sm:basis-full sm:before:me-4 sm:before:text-faint sm:before:content-['·']">{t("hero.anySite")}</span>
            </p>
          </div>
        </div>
      </section>

      {/* Catalog */}
      <Section tone="mist" id="catalog" className="!pt-6 sm:!pt-10">
        <IntegrationsBrowser />
      </Section>

      {/* How connecting works */}
      <Section id="how">
        <Reveal className="mx-auto max-w-[760px] text-center">
          <h2 className="display-2">{t("how.title")}</h2>
        </Reveal>
        <ul className="mt-12 grid gap-px overflow-hidden rounded-[28px] bg-line ring-1 ring-line md:grid-cols-3 lg:mt-16">
          {how.map((h, i) => (
            <Reveal as="li" key={h.title} index={i} inner className="icon-host flex items-start gap-3.5 bg-paper p-7 sm:p-9">
              <svg viewBox="0 0 24 24" className="icon-glyph mt-px size-6 shrink-0 text-ink" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{HOW_ICONS[i]}</svg>
              <div className="min-w-0">
                <h3 className="font-display text-[21px] font-semibold leading-[26px] tracking-[-0.02em] text-ink">{h.title}</h3>
                <p className="mt-2 text-[16px] leading-relaxed text-muted">{h.body}</p>
              </div>
            </Reveal>
          ))}
        </ul>
        <p className="mt-8 text-center"><LearnMore href="/security#vault">{t("how.more")}</LearnMore></p>
      </Section>

      {/* Browser fallback */}
      <Section tone="mist" id="any-website">
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:gap-20">
          <Reveal className="max-w-[580px]">
            <h2 className="display-2">{t("browserFallback.title")}</h2>
            <p className="body-lg mt-5 text-muted">{t("browserFallback.body")}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <PillLink href="/downloads" variant="secondary" chevron>{t("browserFallback.cta")}</PillLink>
            </div>
          </Reveal>
          <Reveal index={2} className="flex justify-center">
            <div className="relative">
              <Mascot pose="peek" size={260} alt={t("browserFallback.alt")} className="h-auto w-[200px] sm:w-[260px]" />
              <span className="absolute -end-2 bottom-6"><AppGlyph app="browser" size={56} /></span>
            </div>
          </Reveal>
        </div>
      </Section>

      <WorkStrip variant="integrations" />

      {/* CTA */}
      <Section tight>
        <Reveal>
          <CtaBand
            title={t("cta.title")}
            lead={t("cta.lead")}
            primary={{ href: "https://app.tavix.dev/sign-up", label: t("cta.primary") }}
            secondary={{ href: "/use-cases", label: t("cta.secondary") }}
          />
        </Reveal>
      </Section>
    </>
  );
}

