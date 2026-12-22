import type { ReactNode } from "react";

import { Mascot } from "../../ui/brand/mascot";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { AppGlyph, PillLink, Reveal, Section } from "../marketing";
import { GetVixi, PageHero } from "./parts";

/** `children` is the searchable list. */
function IntegrationsPageBody({ children }: { children: ReactNode }) {
  const t = useT("pages.integrations");
  return (
    <>
      <PageHero title={t("title")} lead={t("lead")} />
      <Section tone="mist" className="!pt-6 sm:!pt-10">
        {children}
      </Section>
      <Section>
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] lg:gap-20">
          <Reveal className="max-w-[580px]">
            <h2 className="display-2">{t("fallback.title")}</h2>
            <p className="body-lg mt-5 text-muted">{t("fallback.body")}</p>
            <div className="mt-8">
              <PillLink href="/chrome" variant="secondary" chevron>
                {t("fallback.cta")}
              </PillLink>
            </div>
          </Reveal>
          <Reveal index={2} className="flex justify-center">
            <div className="relative">
              <Mascot pose="peek" size={260} alt="" className="h-auto w-[200px] sm:w-[260px]" />
              <span className="absolute -end-2 bottom-6">
                <AppGlyph app="chrome" size={56} decorative />
              </span>
            </div>
          </Reveal>
        </div>
      </Section>
      <Section tone="mist" tight>
        <GetVixi />
      </Section>
    </>
  );
}

export const IntegrationsPage = withPageI18n(IntegrationsPageBody);
