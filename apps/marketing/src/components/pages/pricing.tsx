import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { DownloadButton } from "../landing/download-button";
import {
  type AppId,
  AppGlyph,
  appName,
  LearnMore,
  Reveal,
  Section,
  SectionHeading,
} from "../marketing";
import { Faq } from "../marketing/faq";
import { Checks, GetVixi, InfoCard, PageHero } from "./parts";

function PlanHead({ namespace }: { namespace: string }) {
  const t = useT(namespace);
  return (
    <>
      <h2 className="font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">
        {t("name")}
      </h2>
      <p className="mt-6 font-display text-[clamp(44px,5vw,60px)] font-semibold leading-none tracking-[-0.04em] text-ink">
        {t("price")}
      </p>
      <p className="mt-3 text-[16px] text-muted">{t("per")}</p>
    </>
  );
}

function PricingPageBody() {
  const t = useT("pages.pricing");
  const root = useT();
  return (
    <>
      <PageHero title={t("title")} lead={t("lead")} />
      <div className="relative bg-paper pb-24 lg:pb-32">
        <div className="container-text grid items-stretch gap-5 lg:grid-cols-2">
          <Reveal
            inner
            className="flex flex-col rounded-[28px] bg-paper p-7 shadow-[0_24px_60px_-28px_color-mix(in_oklab,var(--iris)_45%,transparent)] ring-2 ring-[var(--iris)] sm:p-10"
          >
            <PlanHead namespace="pages.pricing.app" />
            <Checks
              className="mt-8 border-t border-line pt-8"
              items={t.raw<string[]>("app.items")}
            />
            <div className="mt-auto pt-9">
              <DownloadButton className="w-full" />
            </div>
          </Reveal>
          <Reveal index={1} inner className="flex flex-col rounded-[28px] bg-mist p-7 sm:p-10">
            <PlanHead namespace="pages.pricing.agents" />
            <ul className="mt-8 space-y-4 border-t border-line pt-8">
              {t.raw<Array<[AppId, string]>>("agents.rows").map(([app, how]) => (
                <li key={app} className="flex items-center gap-4">
                  <AppGlyph app={app} size={40} decorative className="!bg-paper" />
                  <span className="min-w-0">
                    <span className="block text-[16px] font-semibold tracking-[-0.01em] text-ink">
                      {appName(root, app)}
                    </span>
                    <span className="block text-[14.5px] leading-snug text-muted">{how}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-7 text-[15px] leading-relaxed text-muted">{t("agents.note")}</p>
            <div className="mt-auto pt-6">
              <LearnMore href="/integrations#agents" className="!text-[16px]">
                {root("landing.plans.cta")}
              </LearnMore>
            </div>
          </Reveal>
        </div>
      </div>

      <Section tone="mist">
        <Reveal>
          <SectionHeading title={t("always.title")} />
        </Reveal>
        <ul className="mt-12 grid gap-4 md:grid-cols-3 md:gap-5 lg:mt-16">
          {t.raw<Array<{ title: string; body: string }>>("always.items").map((item, i) => (
            <li key={item.title}>
              <InfoCard index={i} title={item.title} body={item.body} />
            </li>
          ))}
        </ul>
      </Section>

      <Section container="text" id="faq">
        <Reveal>
          <SectionHeading title={t("faqTitle")} />
        </Reveal>
        <Faq namespace="pages.pricing.faqs" className="mt-12" />
      </Section>

      <Section tone="mist" tight>
        <GetVixi />
      </Section>
    </>
  );
}

export const PricingPage = withPageI18n(PricingPageBody);
