import { Demo } from "@/components/demos/lazy";

/** Scenario per components/demos/usage.ts (HOME_USAGE.developers). */
const SCENARIO = "a" as const;
import { LearnMore, Reveal, Section, SectionHeading } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";

/** For builders: a full-width demo, so the intro is centred (one alignment rule: split layouts left, full-width centred). */
export async function Developers() {
  const t = await getT("landing.developers");
  const points = t.raw<string[]>("points");
  return (
    <Section aria-label={t("label")}>
      <Reveal>
        <SectionHeading
          title={t("title")}
          lead={t("lead")}
        />
      </Reveal>
      <div className="mt-12 sm:mt-14">
        <Demo id="code" scenario={SCENARIO} />
      </div>
      <ul className="mt-12 grid gap-8 sm:mt-14 md:grid-cols-3 md:gap-10">
        {points.map((p, i) => (
          <Reveal as="li" key={p} index={i} className="border-t border-line pt-6">
            <h3 className="font-display text-[21px] font-semibold tracking-[-0.02em]">{p}</h3>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-10 text-center"><LearnMore href="/docs/coding" /></Reveal>
    </Section>
  );
}
