import type { ReactNode } from "react";

import { GITHUB_REPOSITORY_URL } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { SecretCard } from "../landing/security";
import {
  LearnMore,
  LineIcon,
  type LineIconName,
  PillLink,
  Reveal,
  Section,
  SectionHeading,
} from "../marketing";
import { Faq } from "../marketing/faq";
import { Checks, FeatureRow, GetVixi, PageHero, Stage } from "./parts";

/** Each one jumps to its section below. */
const PILLARS: Array<{ id: string; icon: LineIconName }> = [
  { id: "modes", icon: "dial" },
  { id: "approvals", icon: "shield" },
  { id: "secrets", icon: "key" },
  { id: "data", icon: "computer" },
];

/** `modes` and `approval` are the two working controls. */
function SecurityPageBody({ modes, approval }: { modes?: ReactNode; approval?: ReactNode }) {
  const t = useT("pages.security");
  return (
    <>
      <PageHero layout="split" title={t("title")} lead={t("lead")} pose="shield" />
      <div className="container-wide relative bg-paper pb-20 lg:pb-28">
        <ul className="grid gap-px overflow-hidden rounded-[28px] bg-line ring-1 ring-line sm:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((pillar, i) => (
            <Reveal as="li" key={pillar.id} index={i} inner className="bg-paper">
              <a
                href={`#${pillar.id}`}
                className="group flex h-full items-start gap-4 p-6 transition-colors hover:bg-cloud"
              >
                <LineIcon name={pillar.icon} />
                <span>
                  <span className="block font-display text-[19px] font-semibold leading-6 tracking-[-0.018em] text-ink">
                    {t(`pillars.${pillar.id}.title`)}
                  </span>
                  <span className="mt-1 block text-[15px] leading-snug text-muted">
                    {t(`pillars.${pillar.id}.body`)}
                  </span>
                </span>
              </a>
            </Reveal>
          ))}
        </ul>
      </div>

      <Section tone="mist" id="modes">
        <FeatureRow
          title={t("modes.title")}
          visual={
            <div className="rounded-[28px] bg-paper p-5 shadow-[var(--shadow)] ring-1 ring-line sm:p-8">
              {modes}
            </div>
          }
        >
          <p>{t("modes.body")}</p>
          <Checks items={t.raw<string[]>("modes.checks")} />
          <LearnMore href="/docs/permission-modes">{t("modes.link")}</LearnMore>
        </FeatureRow>
      </Section>

      <Section id="approvals">
        <FeatureRow
          reverse
          title={t("approvals.title")}
          visual={
            <Stage>
              <div className="mx-auto max-w-[420px]">{approval}</div>
            </Stage>
          }
        >
          <p>{t("approvals.body")}</p>
          <Checks items={t.raw<string[]>("approvals.checks")} />
        </FeatureRow>
      </Section>

      <Section tone="ink" id="secrets">
        <FeatureRow
          title={t("secrets.title")}
          visual={
            <Stage className="ring-1 ring-line">
              <div className="mx-auto max-w-[440px]">
                <SecretCard />
              </div>
            </Stage>
          }
        >
          <p>{t("secrets.body")}</p>
          <Checks items={t.raw<string[]>("secrets.checks")} />
          <LearnMore href="/docs/secrets">{t("secrets.link")}</LearnMore>
        </FeatureRow>
      </Section>

      <Section id="data">
        <Reveal>
          <SectionHeading title={t("data.title")} lead={t("data.lead")} />
        </Reveal>
        <dl className="mx-auto mt-12 max-w-[980px] divide-y divide-line border-y border-line lg:mt-16">
          {t.raw<Array<{ title: string; body: string }>>("data.rows").map((row, i) => (
            <Reveal
              key={row.title}
              index={i}
              className="grid gap-2 py-7 md:grid-cols-[300px_minmax(0,1fr)] md:gap-10"
            >
              <dt className="font-display text-[21px] font-semibold leading-tight tracking-[-0.02em] text-ink">
                {row.title}
              </dt>
              <dd className="text-[17px] leading-relaxed text-muted">{row.body}</dd>
            </Reveal>
          ))}
        </dl>
        <p className="mt-9 text-center">
          <LearnMore href="/privacy-policy">{t("data.link")}</LearnMore>
        </p>
      </Section>

      <Section tone="mist">
        <Reveal
          inner
          className="rounded-[clamp(24px,2.6vw,34px)] bg-paper p-7 ring-1 ring-line sm:p-12"
        >
          <h2 className="display-3 max-w-[720px]">{t("limits.title")}</h2>
          <p className="body-lg mt-4 max-w-[720px] text-muted">{t("limits.body")}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <PillLink href="/security-policy" variant="secondary" chevron>
              {t("limits.report")}
            </PillLink>
            <PillLink href={GITHUB_REPOSITORY_URL} variant="secondary" chevron>
              {t("limits.source")}
            </PillLink>
          </div>
        </Reveal>
      </Section>

      <Section container="text" id="faq">
        <Reveal>
          <SectionHeading title={t("faqTitle")} />
        </Reveal>
        <Faq namespace="pages.security.faqs" className="mt-12" />
      </Section>

      <Section tone="mist" tight>
        <GetVixi />
      </Section>
    </>
  );
}

export const SecurityPage = withPageI18n(SecurityPageBody);
