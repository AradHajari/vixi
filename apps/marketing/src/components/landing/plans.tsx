import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { type AppId, AppGlyph, PillLink, Reveal, Section, SectionHeading } from "../marketing";
import { Icon, type IconName } from "./bits";

const PILLAR_ICONS: IconName[] = ["terminal", "user", "swap", "plug"];

const AGENTS: Array<{ app: AppId; name: string; left: number; hours: number }> = [
  { app: "claude", name: "Claude Code", left: 62, hours: 3 },
  { app: "codex", name: "Codex", left: 88, hours: 2 },
  { app: "antigravity", name: "Antigravity", left: 41, hours: 5 },
  { app: "opencode", name: "OpenCode", left: 95, hours: 4 },
];

/** Bring your own agents: the picture is the agent list with what is left of each plan. */
function PlansSection() {
  const t = useT("landing.plans");
  const pillars = t.raw<Array<{ title: string; body: string }>>("pillars");
  return (
    <Section id="agents" tone="mist" aria-label={t("label")}>
      <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] lg:gap-16">
        <div>
          <Reveal>
            <SectionHeading
              align="left"
              eyebrow={t("eyebrow")}
              title={t("title")}
              lead={t("lead")}
            />
          </Reveal>
          <ul className="mt-10 grid gap-x-8 gap-y-7 sm:grid-cols-2">
            {pillars.map((pillar, i) => (
              <Reveal as="li" key={pillar.title} index={i} className="icon-host flex gap-3.5">
                <Icon
                  name={PILLAR_ICONS[i]!}
                  className="icon-glyph mt-[2px] size-6 shrink-0 text-ink/70"
                />
                <div className="min-w-0">
                  <h3 className="text-[17px] font-semibold tracking-[-0.012em] text-ink">
                    {pillar.title}
                  </h3>
                  <p className="mt-1 text-[15px] leading-snug text-muted">{pillar.body}</p>
                </div>
              </Reveal>
            ))}
          </ul>
          <Reveal className="mt-10 flex flex-wrap gap-3">
            <PillLink href="/integrations#agents" size="lg" chevron>
              {t("cta")}
            </PillLink>
            <PillLink
              href="/docs/providers-claude"
              variant="secondary"
              size="lg"
              className="!bg-paper"
            >
              {t("cta2")}
            </PillLink>
          </Reveal>
        </div>
        <Reveal inner className="lp-card p-5 sm:p-6">
          <div aria-hidden inert>
            <p className="text-[13px] font-medium text-muted">{t("card.title")}</p>
            <ul className="mt-2 divide-y divide-line">
              {AGENTS.map((agent) => (
                <li key={agent.app} className="flex items-center gap-3.5 py-4">
                  <AppGlyph app={agent.app} size={40} decorative />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="text-[15px] font-semibold text-ink">{agent.name}</span>
                      <span className="text-[12.5px] tabular-nums text-muted">
                        {t("card.left", { percent: agent.left })} ·{" "}
                        {t("card.resets", { hours: agent.hours })}
                      </span>
                    </p>
                    <span className="mt-2.5 block h-1.5 overflow-hidden rounded-full bg-mist">
                      <span
                        className="block h-full rounded-full bg-[var(--iris)]"
                        style={{ width: `${agent.left}%` }}
                      />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            <p className="border-t border-line pt-4 text-[13px] text-muted">{t("card.note")}</p>
          </div>
        </Reveal>
      </div>
    </Section>
  );
}

export const Plans = withPageI18n(PlansSection);
