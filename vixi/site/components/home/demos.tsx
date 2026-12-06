import { getTranslations } from "next-intl/server";
import type { DemoUi, Scene } from "@/components/demos/types";
import { Section, SectionHeading } from "@/components/marketing/section";
import { USE_CASES, hrefForUseCase, type UseCaseSlug } from "@/lib/use-cases";
import { DemoTabs, type DemoTab } from "@/components/demos/demo-tabs";

/** Tab order on the home page: the everyday ones first, the not-yet-live one last. */
const ORDER: UseCaseSlug[] = ["memory", "coding", "slack", "email", "calendar", "github", "devices", "travel", "shopping", "payments"];

/** "Watch Vixi work." Pill tabs switch one demo window. */
export async function Demos() {
  const t = await getTranslations("showcase");
  const status = Object.fromEntries(USE_CASES.map((u) => [u.slug, u.status])) as Record<UseCaseSlug, "live" | "soon">;
  const tabs: DemoTab[] = ORDER.map((slug) => ({
    slug,
    label: t(`demosSection.tabs.${slug}`),
    soon: status[slug] === "soon",
    href: hrefForUseCase(slug),
    scene: t.raw(`demos.${slug}`) as Scene,
  }));
  return (
    <Section id="demos" tone="mist" className="!pt-20 sm:!pt-24" aria-labelledby="demos-title">
      <SectionHeading id="demos-title" title={t("demosSection.title")} />
      <DemoTabs tabs={tabs} ui={t.raw("ui") as DemoUi} tabsLabel={t("demosSection.tabsLabel")} soonLabel={t("demosSection.soon")} learnMore={t("demosSection.learnMore")} />
    </Section>
  );
}
