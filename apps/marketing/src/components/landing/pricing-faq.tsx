import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { LearnMore, Reveal, Section, SectionHeading } from "../marketing";
import { Faq } from "../marketing/faq";
import { DownloadButton } from "./download-button";

function PricingFaqSection() {
  const t = useT("landing.pricingFaq");
  return (
    <>
      <Section tone="mist" aria-label={t("pricingLabel")} className="!pb-0">
        <Reveal
          inner
          className="lp-card flex flex-col gap-8 p-8 sm:p-12 md:flex-row md:items-center md:justify-between lg:p-14"
        >
          <div className="max-w-[520px]">
            <h2 className="display-2">{t("title")}</h2>
            <p className="body-lg mt-5 text-muted">{t("lead")}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3 md:flex-col md:items-start">
            <DownloadButton />
            <LearnMore href="/pricing">{t("seePricing")}</LearnMore>
          </div>
        </Reveal>
      </Section>
      <Section tone="mist" container="text" aria-label={t("questionsLabel")}>
        <Reveal>
          <SectionHeading title={t("questionsTitle")} />
        </Reveal>
        <Faq namespace="landing.pricingFaq.faqs" className="mt-12" />
      </Section>
    </>
  );
}

export const PricingFaq = withPageI18n(PricingFaqSection);
