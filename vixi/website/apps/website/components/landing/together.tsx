import { Demo } from "@/components/demos/lazy";

/** Scenario per components/demos/usage.ts (HOME_USAGE.together). */
const SCENARIO = "a" as const;
import { Badge } from "@/components/pages/badge";
import { AppGlyph, LearnMore, Reveal, Section, SectionHeading, type AppId } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";
import { Icon, type IconName } from "./bits";

const APPS_SHOWN: AppId[] = ["gmail", "calendar", "drive", "slack", "github", "shopify", "whatsapp", "telegram", "spotify", "claude", "codex"];

/** Copy: landing.together.platforms.<key>.name / .label */
const PLATFORMS: { key: string; icon: IconName; live: boolean }[] = [
  { key: "web", icon: "globe", live: true },
  { key: "android", icon: "android", live: true },
  { key: "iphone", icon: "iphone", live: false },
  { key: "desktop", icon: "laptop", live: false },
];

/**
 * Everything together: one Vixi across phone, computer and web. Under the demo, two quiet rows: where Vixi runs
 * today, and the apps it works with (one line plus a link; the full list lives on /integrations).
 */
export async function Together() {
  const t = await getT("landing.together");
  return (
    <Section id="integrations" className="!pt-16 sm:!pt-24">
      <Reveal>
        <SectionHeading
          title={t("title")}
        />
      </Reveal>
      <div className="mt-14 sm:mt-16">
        <Demo id="devices" scenario={SCENARIO} />
      </div>

      <div className="mt-14 grid gap-12 border-t border-line pt-12 sm:mt-16 lg:grid-cols-2 lg:gap-16">
        <Reveal>
          <h3 className="display-3">{t("whereItRuns")}</h3>
          <ul className="mt-7 grid grid-cols-1 gap-x-6 gap-y-5 min-[360px]:grid-cols-2" aria-label={t("whereLabel")}>
            {PLATFORMS.map((p) => (
              <li key={p.key} className="icon-host flex items-start gap-3">
                <Icon name={p.icon} className="icon-glyph mt-px size-6 shrink-0 text-ink" />
                <span className="flex min-w-0 flex-col items-start gap-1.5">
                  <span className="text-[16px] font-medium leading-tight text-ink">{t(`platforms.${p.key}.name`)}</span>
                  {p.live && <Badge tone="live">{t(`platforms.${p.key}.label`)}</Badge>}
                </span>
              </li>
            ))}
          </ul>
          <LearnMore href="/downloads" className="mt-7">{t("download")}</LearnMore>
        </Reveal>
        <Reveal delay={80}>
          <h3 className="display-3">{t("yourApps")}</h3>
          <ul className="mt-7 flex flex-wrap gap-2.5" aria-label={t("appsLabel")}>
            {APPS_SHOWN.map((a) => (
              <li key={a}><AppGlyph app={a} size={40} /></li>
            ))}
          </ul>
          <LearnMore href="/integrations" className="mt-7">{t("allIntegrations")}</LearnMore>
        </Reveal>
      </div>
    </Section>
  );
}
