import { DemoShowcase } from "@/components/demos/lazy";
import { HOME_USAGE } from "@/components/demos/usage";
import type { DemoId } from "@/components/demos/types";
import { Reveal, Section, SectionHeading } from "@/components/marketing";
import { hrefForUseCase, type UseCaseSlug } from "@vixi/ui/lib/brand";
import { getT } from "@/lib/i18n/server";

/** `slug` links the tab to its use-case page; "ideas" (Vixi noticing things for you) has no page of its own. */
const SHOWN: { id: DemoId; slug?: UseCaseSlug }[] = [
  { id: "payments", slug: "payments" },
  { id: "memory", slug: "memory" },
  { id: "github", slug: "github" },
  { id: "slack", slug: "slack" },
  { id: "ideas" },
  { id: "calendar", slug: "calendar" },
  { id: "travel", slug: "travel" },
  { id: "email", slug: "email" },
  { id: "shopping", slug: "shopping" },
];

/** "See Vixi work": the tabbed demo showcase, with a "Learn more" link to each use case. Tight top so the window fits the screen. */
export async function DemosSection() {
  const t = await getT("landing.demos");
  return (
    <Section id="demos" tone="mist" className="!pt-20 sm:!pt-24">
      <Reveal>
        <SectionHeading title={t("title")} />
      </Reveal>
      <div className="mt-10 sm:mt-12">
        <DemoShowcase
          scenarios={HOME_USAGE.showcase}
          hrefs={Object.fromEntries(SHOWN.filter((s) => s.slug).map((s) => [s.id, hrefForUseCase(s.slug!)]))}
        />
      </div>
    </Section>
  );
}
