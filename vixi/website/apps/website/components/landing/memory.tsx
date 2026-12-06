import type { ReactNode } from "react";
import { LearnMore, Reveal, Section, SectionHeading } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";
import { CheckIcon, Icon } from "./bits";

/** Copy: landing.memory.{now,later,panel}. One story: tell Vixi once on the phone, it uses it weeks later on the laptop. */
function Bubble({ me, children }: { me?: boolean; children: ReactNode }) {
  return (
    <p className={me
      ? "ms-auto max-w-[88%] rounded-[20px] rounded-ee-[6px] bg-ink px-4 py-2.5 text-[15px] leading-[21px] text-paper"
      : "max-w-[88%] rounded-[20px] rounded-es-[6px] bg-mist px-4 py-2.5 text-[15px] leading-[21px] text-ink"}>
      {children}
    </p>
  );
}

function Moment({ label, you, tuti, tag, index }: { label: string; you: string; tuti: string; tag: string; index: number }) {
  return (
    <Reveal index={index} inner className="lp-card flex flex-col gap-3 p-6 sm:p-7">
      <p className="text-[13px] font-medium text-muted">{label}</p>
      <Bubble me>{you}</Bubble>
      <Bubble>{tuti}</Bubble>
      <p className="mt-1 inline-flex items-center gap-1.5 self-start rounded-full bg-mist px-3 py-1 text-[12.5px] font-medium text-ink">
        <CheckIcon className="size-3.5 text-success" />
        {tag}
      </p>
    </Reveal>
  );
}

/** "It remembers you": the same fact, told once and used later on another device, then the list you control. Split intro, so left-aligned. */
export async function Memory() {
  const t = await getT("landing.memory");
  const items = t.raw<string[]>("panel.items");
  return (
    <Section id="memory" tone="mist">
      <Reveal>
        <SectionHeading align="left" title={t("title")} lead={t("lead")} />
      </Reveal>

      <div className="mt-12 grid grid-cols-[minmax(0,1fr)] gap-4 sm:mt-14 md:grid-cols-3 md:gap-5">
        <Moment index={0} label={t("now.label")} you={t("now.you")} tuti={t("now.tuti")} tag={t("now.saved")} />
        <Moment index={1} label={t("later.label")} you={t("later.you")} tuti={t("later.tuti")} tag={t("later.used")} />
        <Reveal index={2} inner className="lp-card flex flex-col p-6 sm:p-7">
          <p className="text-[13px] font-medium text-muted">{t("panel.title")}</p>
          <ul className="mt-3 divide-y divide-line">
            {items.map((m) => (
              <li key={m} className="flex items-center gap-3 py-2.5 text-[15px] text-ink">
                <span className="min-w-0 flex-1 truncate">{m}</span>
                <span className="icon-host flex shrink-0 gap-1.5 text-muted">
                  <span role="img" aria-label={t("panel.edit")} className="inline-flex size-8 items-center justify-center rounded-full bg-mist"><Icon name="pencil" className="size-4" /></span>
                  <span role="img" aria-label={t("panel.delete")} className="inline-flex size-8 items-center justify-center rounded-full bg-mist"><Icon name="trash" className="size-4" /></span>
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
      <Reveal className="mt-10"><LearnMore href="/docs/memory" /></Reveal>
    </Section>
  );
}
