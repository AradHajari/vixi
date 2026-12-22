import { GITHUB_REPOSITORY_URL } from "../../lib/site";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { PillLink, Reveal, Section, SectionHeading } from "../marketing";
import { Commands } from "./install-command";

function OpenSourceSection() {
  const t = useT("landing.openSource");
  return (
    <Section id="open-source" tone="mist" aria-labelledby="open-source-title">
      <Reveal>
        <SectionHeading title={<span id="open-source-title">{t("title")}</span>} lead={t("lead")} />
      </Reveal>
      <Reveal className="mx-auto mt-10 max-w-[860px]">
        <Commands />
      </Reveal>
      <Reveal className="mt-8 flex flex-wrap justify-center gap-3">
        <PillLink href={GITHUB_REPOSITORY_URL} external>
          {t("github")}
        </PillLink>
        <PillLink href="/docs/install" variant="secondary" className="!bg-paper">
          {t("docs")}
        </PillLink>
        <PillLink href="/download" variant="secondary" className="!bg-paper">
          {t("download")}
        </PillLink>
      </Reveal>
      <p className="mx-auto mt-6 max-w-[680px] text-center text-[14.5px] text-muted">
        {t("licence")}
      </p>
    </Section>
  );
}

export const OpenSource = withPageI18n(OpenSourceSection);
