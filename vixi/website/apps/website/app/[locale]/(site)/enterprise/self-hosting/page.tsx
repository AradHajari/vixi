import type { Metadata } from "next";
import { Reveal, Section } from "@/components/marketing";
import { FeatureGrid, type Feature } from "@/components/work/ent-features";
import { EntSubHero } from "@/components/work/ent-sub-hero";
import { EntCta, Head, SEC } from "@/components/work/ent-sub";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import type { GLYPH } from "@/components/work/visuals";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "entstory.self.meta");
  return pageMetadata({ locale, path: "/enterprise/self-hosting", title: t("title"), description: t("description") });
}

const GLYPHS: Array<keyof typeof GLYPH> = ["share", "lock", "key", "check", "user", "bubble"];

/** `/enterprise/self-hosting`: run Vixi AI for Work on your own servers or cloud account. Copy: entstory.self. */
export default async function Page() {
  const s = await getT("entstory");
  const steps = s.raw<Feature[]>("self.steps.items");
  return (
    <>
      <EntSubHero eyebrow={s("self.eyebrow")} title={s("self.title")} lead={s("self.lead")} back={s("self.back")} crumb={s("self.eyebrow")} path="/enterprise/self-hosting" />
      <Section tone="mist" id="features" aria-labelledby="features-title" tight className={SEC}>
        <Reveal><Head id="features-title" title={s("self.features.title")} /></Reveal>
        <div className="mt-6"><FeatureGrid items={s.raw<Feature[]>("self.features.items")} glyphs={GLYPHS} /></div>
      </Section>
      <Section id="start" aria-labelledby="start-title" tight className={SEC}>
        <Reveal><Head id="start-title" title={s("self.steps.title")} /></Reveal>
        <ol className="mt-6 grid gap-3 md:grid-cols-3 lg:gap-4">
          {steps.map((st, i) => (
            <Reveal as="li" key={st.title} index={i} inner className="rounded-[22px] bg-mist p-6">
              <p className="font-display text-[15px] font-semibold text-accent-strong tabular-nums">{String(i + 1).padStart(2, "0")}</p>
              <h3 className="mt-2 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{st.title}</h3>
              <p className="mt-1.5 text-[16px] leading-snug text-muted">{st.body}</p>
            </Reveal>
          ))}
        </ol>
        <p className="mt-6 text-center text-[14.5px] text-muted">{s("self.note")}</p>
      </Section>
      <EntCta />
    </>
  );
}
