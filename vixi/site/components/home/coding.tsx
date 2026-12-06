import { getTranslations } from "next-intl/server";
import { CodingWindow, type CodingStrings } from "@/components/demos/coding-window";
import { LearnMore, Section, SectionHeading } from "@/components/marketing/section";
import { hrefForUseCase } from "@/lib/use-cases";

/** "Vixi runs your coding agent." The coding window, then three short points. */
export async function Coding() {
  const t = await getTranslations("showcase");
  const points = t.raw("coding.points") as string[];
  const s = { ...(t.raw("coding.window") as Omit<CodingStrings, "play" | "pause" | "approve">), play: t("ui.play"), pause: t("ui.pause"), approve: t("ui.approve") };
  return (
    <Section id="coding" aria-labelledby="coding-title">
      <SectionHeading id="coding-title" title={t("coding.title")} lead={t("coding.lead")} />
      <div className="mt-10 sm:mt-12"><CodingWindow s={s} /></div>
      <ul className="mt-12 grid gap-8 sm:mt-14 md:grid-cols-3 md:gap-10">
        {points.map((p) => (
          <li key={p} className="border-t border-line pt-6">
            <h3 className="font-display text-[21px] font-semibold tracking-[-0.018em] text-ink">{p}</h3>
          </li>
        ))}
      </ul>
      <p className="mt-10 text-center"><LearnMore href={hrefForUseCase("coding")} aria-label={`${t("coding.learnMore")}: ${t("coding.title")}`}>{t("coding.learnMore")}</LearnMore></p>
    </Section>
  );
}
