import type { ReactNode } from "react";

import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { LearnMore, Reveal, Section, SectionHeading } from "../marketing";
import { CheckIcon, Icon } from "./bits";

function Bubble({ me, children }: { me?: boolean; children: ReactNode }) {
  return (
    <p
      className={
        me
          ? "ms-auto max-w-[88%] rounded-[20px] rounded-ee-[6px] bg-ink px-4 py-2.5 text-[15px] leading-[21px] text-paper"
          : "me-auto max-w-[88%] rounded-[20px] rounded-es-[6px] bg-mist px-4 py-2.5 text-[15px] leading-[21px] text-ink"
      }
    >
      {children}
    </p>
  );
}

function Moment({
  label,
  you,
  agent,
  tag,
  index,
}: {
  label: string;
  you: string;
  agent: string;
  tag: string;
  index: number;
}) {
  return (
    <Reveal index={index} inner className="lp-card flex flex-col gap-3 p-6 sm:p-7">
      <p className="text-[13px] font-medium text-muted">{label}</p>
      <Bubble me>{you}</Bubble>
      <Bubble>{agent}</Bubble>
      <p className="mt-1 inline-flex items-center gap-1.5 self-start rounded-full bg-mist px-3 py-1 text-[12.5px] font-medium text-ink">
        <CheckIcon className="size-3.5 text-success" />
        {tag}
      </p>
    </Reveal>
  );
}

/** One fact told to one agent, used later by another, then the list the user controls. */
function MemorySection() {
  const t = useT("landing.memory");
  return (
    <Section id="memory" tone="mist">
      <Reveal>
        <SectionHeading align="left" title={t("title")} lead={t("lead")} />
      </Reveal>
      <div className="mt-12 grid grid-cols-[minmax(0,1fr)] gap-4 sm:mt-14 md:grid-cols-3 md:gap-5">
        <Moment
          index={0}
          label={t("now.label")}
          you={t("now.you")}
          agent={t("now.agent")}
          tag={t("now.saved")}
        />
        <Moment
          index={1}
          label={t("later.label")}
          you={t("later.you")}
          agent={t("later.agent")}
          tag={t("later.used")}
        />
        <Reveal index={2} inner className="lp-card flex flex-col p-6 sm:p-7">
          <p className="text-[13px] font-medium text-muted">{t("panel.title")}</p>
          <ul className="mt-3 divide-y divide-line">
            {t.raw<string[]>("panel.items").map((item) => (
              <li key={item} className="flex items-center gap-3 py-2.5 text-[15px] text-ink">
                <span className="min-w-0 flex-1 leading-snug">{item}</span>
                <span className="icon-host flex shrink-0 gap-1.5 text-muted">
                  {(["pencil", "trash"] as const).map((name) => (
                    <span
                      key={name}
                      role="img"
                      aria-label={name === "pencil" ? t("panel.edit") : t("panel.delete")}
                      className="inline-flex size-8 items-center justify-center rounded-full bg-mist"
                    >
                      <Icon name={name} className="size-4" />
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-auto flex items-center gap-2 pt-4 text-[13.5px] text-muted">
            <Icon name="eye" className="size-4 shrink-0" />
            {t("panel.note")}
          </p>
        </Reveal>
      </div>
      <Reveal className="mt-10">
        <LearnMore href="/memory" />
      </Reveal>
    </Section>
  );
}

export const Memory = withPageI18n(MemorySection);
