import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { DoneDot, Icon } from "@/components/marketing/icons";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, Section, SectionHeading } from "@/components/marketing/section";
import { hrefForUseCase } from "@/lib/use-cases";

function Bubble({ me, children }: { me?: boolean; children: ReactNode }) {
  return (
    <p className={me
      ? "ms-auto max-w-[88%] rounded-[20px] rounded-ee-[6px] bg-ink px-4 py-2.5 text-[15px] leading-[21px] text-paper"
      : "max-w-[88%] rounded-[20px] rounded-es-[6px] bg-mist px-4 py-2.5 text-[15px] leading-[21px] text-ink"}>
      {children}
    </p>
  );
}

type MomentCopy = { label: string; you: string; vixi: string; tag: string };

function Moment({ m, index }: { m: MomentCopy; index: number }) {
  return (
    <Reveal index={index} inner className="lp-card flex flex-col gap-3 p-6 sm:p-7">
      <h3 className="text-[13px] font-medium text-muted">{m.label}</h3>
      <Bubble me>{m.you}</Bubble>
      <Bubble>{m.vixi}</Bubble>
      <p className="mt-1 inline-flex items-center gap-1.5 self-start rounded-full bg-mist px-3 py-1 text-[12.5px] font-medium text-ink">
        <DoneDot className="size-3.5" />{m.tag}
      </p>
    </Reveal>
  );
}

/** "Tell Vixi once. It remembers." Told on the phone, used weeks later on the laptop, then the list you control. */
export async function Memory() {
  const t = await getTranslations("showcase.memory");
  const panel = t.raw("panel") as { title: string; items: string[]; edit: string; delete: string; note: string };
  return (
    <Section id="memory" tone="mist" aria-labelledby="memory-title">
      <Reveal><SectionHeading id="memory-title" align="left" title={t("title")} lead={t("lead")} /></Reveal>
      <div className="mt-12 grid grid-cols-[minmax(0,1fr)] gap-4 sm:mt-14 md:grid-cols-3 md:gap-5">
        <Moment index={0} m={t.raw("now") as MomentCopy} />
        <Moment index={1} m={t.raw("later") as MomentCopy} />
        <Reveal index={2} inner className="lp-card flex flex-col p-6 sm:p-7">
          <h3 className="text-[13px] font-medium text-muted">{panel.title}</h3>
          <ul className="mt-3 divide-y divide-line">
            {panel.items.map((m) => (
              <li key={m} className="flex items-center gap-3 py-2.5 text-[15px] text-ink">
                <span className="min-w-0 flex-1 truncate">{m}</span>
                <span className="flex shrink-0 gap-1.5 text-muted">
                  <span className="inline-flex size-8 items-center justify-center rounded-full bg-mist"><Icon name="pencil" className="size-4" label={panel.edit} /></span>
                  <span className="inline-flex size-8 items-center justify-center rounded-full bg-mist"><Icon name="trash" className="size-4" label={panel.delete} /></span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-auto flex items-center gap-2 pt-4 text-[13.5px] text-muted"><Icon name="eye" className="size-4 shrink-0" />{panel.note}</p>
        </Reveal>
      </div>
      <Reveal className="mt-10"><LearnMore href={hrefForUseCase("memory")} aria-label={`${t("learnMore")}: ${t("title")}`}>{t("learnMore")}</LearnMore></Reveal>
    </Section>
  );
}
