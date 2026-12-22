import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { Link } from "../../ui/link";
import {
  LearnMore,
  LineIcon,
  type LineIconName,
  Reveal,
  Section,
  SectionHeading,
  TextChevron,
} from "../marketing";

const TILES: Array<{ key: string; icon: LineIconName; href: string }> = [
  { key: "coding", icon: "coding", href: "/use-cases/coding" },
  { key: "pullRequests", icon: "pullRequest", href: "/use-cases/pull-requests" },
  { key: "memory", icon: "memory", href: "/memory" },
  { key: "chrome", icon: "browser", href: "/chrome" },
  { key: "computer", icon: "computer", href: "/computer" },
  { key: "devices", icon: "devices", href: "/use-cases/devices" },
  { key: "handoffs", icon: "handoff", href: "/docs/portable-handoffs" },
  { key: "issues", icon: "issue", href: "/docs/source-control" },
  { key: "schedule", icon: "schedule", href: "/docs/project-settings" },
  { key: "tools", icon: "tools", href: "/docs/tools" },
];

function UseCasesSection() {
  const t = useT("landing.useCases");
  return (
    <Section aria-label={t("label")}>
      <Reveal>
        <SectionHeading title={t("title")} />
      </Reveal>
      <ul className="mt-12 grid grid-cols-2 gap-3 sm:mt-14 sm:gap-4 lg:grid-cols-5">
        {TILES.map((tile, i) => (
          <Reveal as="li" key={tile.key} index={i % 5}>
            <Link
              href={tile.href}
              className="lp-card card-lift group flex h-full flex-col p-4 sm:p-6 lg:p-5 xl:p-6"
            >
              <LineIcon name={tile.icon} />
              <span className="mt-5 block font-display text-[16px] sm:text-[18px] lg:text-[16px] xl:text-[18px] font-semibold leading-snug tracking-[-0.018em] text-ink">
                <TextChevron text={t(`items.${tile.key}`)} />
              </span>
            </Link>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 text-center">
        <LearnMore href="/use-cases">{t("all")}</LearnMore>
      </Reveal>
    </Section>
  );
}

export const UseCases = withPageI18n(UseCasesSection);
