import type { ReactNode } from "react";

import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { type AppId, AppGlyph, LearnMore, Reveal, Section, SectionHeading } from "../marketing";
import { Icon, type IconName } from "./bits";

const AGENTS: AppId[] = [
  "claude",
  "codex",
  "opencode",
  "antigravity",
  "grok",
  "github",
  "gitlab",
  "linear",
  "chrome",
  "terminal",
];

const PLATFORMS: Array<{ key: string; icon: IconName }> = [
  { key: "desktop", icon: "laptop" },
  { key: "android", icon: "android" },
  { key: "web", icon: "globe" },
  { key: "terminal", icon: "terminal" },
];

/** `children` is the phone and computer demo. */
function TogetherSection({ children }: { children: ReactNode }) {
  const t = useT("landing.together");
  return (
    <Section id="integrations" className="!pt-16 sm:!pt-24">
      <Reveal>
        <SectionHeading title={t("title")} lead={t("lead")} />
      </Reveal>
      <div className="mt-14 sm:mt-16">{children}</div>
      <div className="mt-14 grid gap-12 border-t border-line pt-12 sm:mt-16 lg:grid-cols-2 lg:gap-16">
        <Reveal>
          <h3 className="display-3">{t("whereItRuns")}</h3>
          <ul
            className="mt-7 grid grid-cols-1 gap-x-6 gap-y-5 min-[360px]:grid-cols-2"
            aria-label={t("whereLabel")}
          >
            {PLATFORMS.map((platform) => (
              <li key={platform.key} className="icon-host flex items-center gap-3">
                <Icon name={platform.icon} className="icon-glyph size-6 shrink-0 text-ink" />
                <span className="text-[16px] font-medium leading-tight text-ink">
                  {t(`platforms.${platform.key}`)}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-[14px] text-muted">{t("iphone")}</p>
          <LearnMore href="/download" className="mt-5">
            {t("download")}
          </LearnMore>
        </Reveal>
        <Reveal delay={80}>
          <h3 className="display-3">{t("yourAgents")}</h3>
          <ul className="mt-7 flex flex-wrap gap-2.5" aria-label={t("agentsLabel")}>
            {AGENTS.map((app) => (
              <li key={app}>
                <AppGlyph app={app} size={40} />
              </li>
            ))}
          </ul>
          <LearnMore href="/integrations" className="mt-7">
            {t("allIntegrations")}
          </LearnMore>
        </Reveal>
      </div>
    </Section>
  );
}

export const Together = withPageI18n(TogetherSection);
