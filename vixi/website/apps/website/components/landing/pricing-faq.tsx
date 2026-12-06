import Link from "@vixi/ui/components/i18n/link";
import { LearnMore, PillLink, Reveal, Section, SectionHeading } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";
import { JsonLd, faqLd } from "@/components/seo/json-ld";

/** Copy: landing.pricingFaq.faqs[i] ({ q, a }); a <link> in an answer goes to the matching href (null: none). */
const FAQ_LINKS: (string | null)[] = ["/security", "/use-cases/memory", "/pricing", "/integrations", "/downloads"];

/** Pricing teaser and FAQ: one mist band, so they read as a single closing section before the CTA. */
export async function PricingFaq() {
  const t = await getT("landing.pricingFaq");
  const faqs = t.raw<{ q: string; a: string }[]>("faqs");
  return (
    <>
      <Section tone="mist" aria-label={t("pricingLabel")} className="!pb-0">
        <Reveal inner className="lp-card flex flex-col gap-10 p-8 sm:p-12 md:flex-row md:items-center md:justify-between lg:p-14">
          <div className="max-w-[500px]">
            <h2 className="display-2">{t("title")}</h2>
            <p className="body-lg mt-5 text-muted">{t("lead")}</p>
            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3">
              <PillLink href="https://app.tavix.dev/sign-up">{t("getTuti")}</PillLink>
              <LearnMore href="/pricing">{t("seePricing")}</LearnMore>
            </div>
          </div>
        </Reveal>
      </Section>

      <Section tone="mist" container="text" aria-label={t("questionsLabel")}>
        <JsonLd data={faqLd(faqs)} />
        <Reveal>
          <SectionHeading title={t("questionsTitle")} />
        </Reveal>
        <Reveal inner className="lp-faq mt-12 border-t border-line">
          {faqs.map((f, i) => (
            <details key={f.q} className="border-b border-line">
              <summary className="flex cursor-pointer items-center justify-between gap-6 py-6 text-start">
                <h3 className="font-display text-[19px] font-semibold leading-snug tracking-[-0.016em] sm:text-[21px]">{f.q}</h3>
                <span aria-hidden className="lp-plus inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-paper text-ink ring-1 ring-line">
                  <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M8 2.5v11M2.5 8h11" /></svg>
                </span>
              </summary>
              <div className="body-lg max-w-[760px] pb-7 pe-12 text-muted">{t.rich(`faqs.${i}.a`, { link: (c) => (FAQ_LINKS[i] ? <Link className="link-more" href={FAQ_LINKS[i]!}>{c}</Link> : c) })}</div>
            </details>
          ))}
        </Reveal>
      </Section>
    </>
  );
}
