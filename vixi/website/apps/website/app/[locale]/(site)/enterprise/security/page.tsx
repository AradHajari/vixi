import type { Metadata } from "next";
import { LearnMore, Reveal, Section } from "@/components/marketing";
import { FeatureGrid, StatusGrid, type Feature, type Status } from "@/components/work/ent-features";
import { EntSubHero } from "@/components/work/ent-sub-hero";
import { EntCta, Head, SEC } from "@/components/work/ent-sub";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import { Glyph, type GLYPH } from "@/components/work/visuals";
import { cx } from "@vixi/ui/lib/cx";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "entstory.sec.meta");
  return pageMetadata({ locale, path: "/enterprise/security", title: t("title"), description: t("description") });
}

const GLYPHS: Array<keyof typeof GLYPH> = ["lock", "shield", "check", "key", "doc", "bookmark"];

/** `/enterprise/security`: how data is protected, an honest compliance status, and where Vixi AI can run (incl. self-hosting). Copy: entstory.sec. */
export default async function Page() {
  const s = await getT("entstory");
  const t = await getT("teams.ent");
  const sec = s.raw<Array<Feature & { status: Status }>>("compliance.items");
  const labels = { live: t("security.live"), coming: t("security.coming"), ask: t("security.ask") };
  const deploy = s.raw<Feature[]>("deploy.options");
  const tags = s.raw<string[]>("deploy.tags");
  return (
    <>
      <EntSubHero eyebrow={s("sec.eyebrow")} title={s("sec.title")} lead={s("sec.lead")} back={s("back")} crumb={s("sec.eyebrow")} path="/enterprise/security" />
      <Section tone="mist" id="protect" aria-labelledby="protect-title" tight className={SEC}>
        <Reveal><Head id="protect-title" title={s("sec.protect.title")} /></Reveal>
        <div className="mt-6"><FeatureGrid items={s.raw<Feature[]>("sec.protect.features")} glyphs={GLYPHS} /></div>
      </Section>
      <Section id="status" aria-labelledby="status-title" tight className={SEC}>
        <Reveal><Head id="status-title" title={s("sec.status.title")} lead={s("sec.status.lead")} /></Reveal>
        <div className="mt-6"><StatusGrid items={sec} labels={labels} /></div>
      </Section>
      <Section tone="mist" id="where" aria-labelledby="where-title" tight className={SEC}>
        <Reveal><Head id="where-title" title={s("sec.where.title")} lead={s("sec.where.lead")} /></Reveal>
        <ul className="mt-6 grid gap-3 md:grid-cols-3 lg:gap-4">
          {deploy.map((d, i) => (
            <Reveal as="li" key={d.title} index={i} inner className={cx("flex flex-col rounded-[22px] bg-paper p-6 ring-1", i === 2 ? "ring-ink/20 shadow-[var(--shadow)]" : "ring-line")}>
              <span className="w-fit rounded-full bg-mist px-2.5 py-1 text-[12.5px] font-semibold text-muted">{tags[i]}</span>
              <h3 className="mt-3 flex items-center gap-2 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{d.title}</h3>
              <p className="mt-1.5 text-[16px] leading-snug text-muted">{d.body}</p>
            </Reveal>
          ))}
        </ul>
        <p className="mt-5 text-center"><LearnMore href="/enterprise/self-hosting">{s("deploy.more")}</LearnMore></p>
      </Section>
      <Section id="more" tight className={SEC}>
        <p className="flex flex-wrap items-center justify-center gap-x-8 gap-y-2 text-center">
          <Glyph name="shield" className="size-5 text-muted" />
          <LearnMore href="/trust">{s("sec.trust")}</LearnMore>
          <LearnMore href="/security">{t("security.link")}</LearnMore>
        </p>
      </Section>
      <EntCta />
    </>
  );
}
