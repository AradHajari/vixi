import type { ReactNode } from "react";

import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { LearnMore, Reveal, Section, SectionHeading } from "../marketing";

/** `children` is the two-agent coding demo. */
function DevelopersSection({ children }: { children: ReactNode }) {
  const t = useT("landing.developers");
  return (
    <Section aria-label={t("label")}>
      <Reveal>
        <SectionHeading title={t("title")} lead={t("lead")} />
      </Reveal>
      <div className="mt-12 sm:mt-14">{children}</div>
      <ul className="mt-12 grid gap-8 sm:mt-14 md:grid-cols-3 md:gap-10">
        {t.raw<string[]>("points").map((point, i) => (
          <Reveal as="li" key={point} index={i} className="border-t border-line pt-6">
            <h3 className="font-display text-[21px] font-semibold tracking-[-0.02em]">{point}</h3>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 text-center">
        <LearnMore href="/use-cases/coding" />
      </Reveal>
    </Section>
  );
}

export const Developers = withPageI18n(DevelopersSection);
