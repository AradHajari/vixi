import type { ReactNode } from "react";

import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { Reveal, Section, SectionHeading } from "../marketing";

/** `children` is the tabbed demo window. The tight top keeps it on screen with the heading. */
function DemosSection({ children }: { children: ReactNode }) {
  const t = useT("landing.demos");
  return (
    <Section id="demos" tone="mist" className="!pt-20 sm:!pt-24">
      <Reveal>
        <SectionHeading title={t("title")} />
      </Reveal>
      <div className="mt-10 sm:mt-12">{children}</div>
    </Section>
  );
}

export const Demos = withPageI18n(DemosSection);
