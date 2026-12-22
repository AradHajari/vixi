import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { Link } from "../../ui/link";
import { PillLink, Reveal, Section, SectionHeading, TextChevron } from "../marketing";

const ITEMS = [
  ["agents", "/integrations#agents"],
  ["memory", "/memory"],
  ["chrome", "/chrome"],
  ["computer", "/computer"],
  ["worktrees", "/docs/thread-sidebar"],
  ["diffs", "/docs/diffs"],
  ["pullRequests", "/use-cases/pull-requests"],
  ["issues", "/docs/source-control"],
  ["handoffs", "/docs/portable-handoffs"],
  ["subagents", "/docs/subagents"],
  ["browser", "/docs/browser"],
  ["devices", "/docs/devices"],
  ["remote", "/docs/remote-access"],
  ["schedule", "/docs/project-settings"],
  ["voice", "/docs/voice-input"],
  ["tools", "/docs/tools"],
] as const;

function CapabilitiesSection() {
  const t = useT("landing.capabilities");
  return (
    <Section id="capabilities" aria-labelledby="capabilities-title">
      <Reveal>
        <SectionHeading
          title={<span id="capabilities-title">{t("title")}</span>}
          lead={t("lead")}
        />
      </Reveal>
      <ul className="mt-12 grid gap-3 sm:mt-14 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
        {ITEMS.map(([id, href], i) => (
          <Reveal as="li" key={id} index={i % 4}>
            <Link href={href} className="lp-card card-lift group flex h-full flex-col p-5">
              <span className="font-display text-[17px] font-semibold leading-snug tracking-[-0.018em] text-ink">
                <TextChevron text={t(`items.${id}.name`)} />
              </span>
              <span className="mt-1.5 block text-[15px] leading-snug text-muted">
                {t(`items.${id}.line`)}
              </span>
            </Link>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 flex flex-wrap justify-center gap-3">
        <PillLink href="/docs/install">{t("install")}</PillLink>
        <PillLink href="/docs/" variant="secondary">
          {t("docs")}
        </PillLink>
      </Reveal>
    </Section>
  );
}

export const Capabilities = withPageI18n(CapabilitiesSection);
