import type { ReactNode } from "react";

import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { PillLink, Reveal, Section, SectionHeading } from "../marketing";
import { Icon, type IconName } from "./bits";

export function SecretCard() {
  const t = useT("landing.security.secret");
  return (
    <div className="rounded-[20px] bg-white/[0.05] p-4 ring-1 ring-white/10" aria-hidden inert>
      <p className="text-[14px] font-semibold text-white">{t("title")}</p>
      <div className="mt-3 flex items-center gap-3 rounded-2xl bg-white/[0.05] px-4 py-3 text-[14px] ring-1 ring-white/10">
        <Icon name="lock" className="size-4 text-white/60" />
        <span className="flex-1 text-white/70">{t("field")}</span>
        <span className="font-mono tracking-wider text-white/50">••••••••</span>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-[1_1_150px] text-[12.5px] leading-snug text-white/55">
          {t("note")}
        </p>
        <span className="shrink-0 rounded-full bg-white/[0.94] px-4 py-2 text-[13.5px] font-semibold text-black">
          {t("save")}
        </span>
      </div>
    </div>
  );
}

function LocalList() {
  const t = useT("landing.security.local");
  return (
    <div>
      <dl className="space-y-2">
        {t.raw<Array<[string, string]>>("rows").map(([name, place]) => (
          <div
            key={name}
            className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.05] px-4 py-3 text-[14px] ring-1 ring-white/10"
          >
            <dt className="text-white">{name}</dt>
            <dd className="text-end text-white/55">{place}</dd>
          </div>
        ))}
      </dl>
      <p className="px-1 pt-3 text-[12.5px] text-white/55">{t("note")}</p>
    </div>
  );
}

function Pillar({
  index,
  icon,
  title,
  children,
}: {
  index: number;
  icon: IconName;
  title: string;
  children: ReactNode;
}) {
  return (
    <Reveal index={index} inner className="lp-ink-card icon-host flex flex-col p-7 sm:p-9">
      <div className="flex items-start gap-3.5">
        <Icon name={icon} className="icon-glyph mt-[2px] size-7 shrink-0 text-white/75" />
        <h3 className="display-3 min-w-0 text-white">{title}</h3>
      </div>
      <div className="mt-8">{children}</div>
    </Reveal>
  );
}

/** The dark band. `approval` and `modes` are the two working controls. */
function SecuritySection({ approval, modes }: { approval?: ReactNode; modes?: ReactNode }) {
  const t = useT("landing.security");
  return (
    <Section id="security" tone="ink" className="lp-band">
      <Reveal>
        <SectionHeading title={t("title")} lead={t("lead")} />
      </Reveal>
      <div className="mt-14 grid grid-cols-[minmax(0,1fr)] gap-4 sm:mt-16 md:grid-cols-2 md:gap-5">
        <Pillar index={0} icon="shield" title={t("pillars.approval")}>
          {approval}
        </Pillar>
        <Pillar index={1} icon="dial" title={t("pillars.modes")}>
          {modes}
        </Pillar>
        <Pillar index={2} icon="lock" title={t("pillars.secrets")}>
          <SecretCard />
        </Pillar>
        <Pillar index={3} icon="laptop" title={t("pillars.local")}>
          <LocalList />
        </Pillar>
      </div>
      <Reveal className="mt-12 flex justify-center">
        <PillLink href="/security" variant="secondary" chevron>
          {t("button")}
        </PillLink>
      </Reveal>
    </Section>
  );
}

export const Security = withPageI18n(SecuritySection);
