import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, PillLink, Section, SectionHeading } from "@/components/marketing/section";
import { Mascot, PrismGlow } from "@/components/brand/mascot";
import { Glyph, GlyphTile, type GlyphName } from "@/components/pages/glyphs";
import { IntegrationsBrowser, type BrowserGroup } from "@/components/pages/integrations-browser";
import { CATEGORIES, INTEGRATIONS } from "@/components/pages/integrations-data";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { SIGN_UP_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.integrations.meta");
  return pageMetadata({ path: "/integrations", title: t("title"), description: t("description") });
}

const HOW_ICONS: GlyphName[] = ["key", "shield", "trash"];

export default async function IntegrationsPage() {
  const t = await getTranslations("pages.integrations");

  const groups: BrowserGroup[] = CATEGORIES.map((cat) => ({
    id: cat,
    title: t(`groups.${cat}.title`),
    chip: t(`groups.${cat}.chip`),
    lead: t(`groups.${cat}.lead`),
    items: INTEGRATIONS.filter((i) => i.cat === cat).map((i) => ({
      id: i.id,
      icon: i.icon,
      soon: i.status === "soon",
      name: t(`items.${i.id}.name`),
      line: t(`items.${i.id}.line`),
      how: t(`items.${i.id}.how`),
    })),
  }));
  const live = INTEGRATIONS.filter((i) => i.status === "live").length;
  const soon = INTEGRATIONS.length - live;
  const [liveText, ...rest] = t("hero.stats", { live, soon }).split(" · ");
  const how = t.raw("how.items") as Array<{ title: string; body: string }>;

  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: "Vixi AI", path: "/" }, { name: t("meta.title"), path: "/integrations" }])} />

      <section className="bg-paper">
        <div className="container-text flex flex-col items-center pb-14 pt-16 text-center sm:pt-24 lg:pb-20 lg:pt-28">
          <h1 className="display-1 max-w-[14ch] text-balance animate-rise">{t("hero.title")}</h1>
          <p className="lead mt-6 max-w-[720px] animate-rise">{t("hero.lead")}</p>
          <p className="mt-7 text-[15px] text-muted animate-rise">
            <span className="font-medium text-ink">{liveText}</span>
            {rest.map((r) => <span key={r}> · {r}</span>)}
          </p>
        </div>
      </section>

      <Section tone="mist" className="!pt-6 sm:!pt-10">
        <IntegrationsBrowser
          groups={groups}
          s={{
            searchLabel: t("browser.searchLabel"),
            placeholder: t("browser.placeholder"),
            filterLabel: t("browser.filterLabel"),
            all: t("browser.all"),
            countOne: t.raw("browser.countOne") as string,
            countMany: t.raw("browser.countMany") as string,
            soon: t("browser.soon"),
            emptyTitle: t("browser.emptyTitle"),
            emptyBody: t("browser.emptyBody"),
            clear: t("browser.clear"),
            results: t.raw("browser.results") as string,
          }}
        />
      </Section>

      <Section>
        <Reveal><SectionHeading title={t("how.title")} /></Reveal>
        <div className="mt-14 grid gap-px overflow-hidden rounded-[28px] bg-line ring-1 ring-line md:grid-cols-3 lg:mt-20">
          {how.map((it, i) => (
            <Reveal key={it.title} index={i} className="bg-paper p-8 sm:p-9">
              <GlyphTile name={HOW_ICONS[i] ?? "check"} className="bg-mist" />
              <h3 className="mt-6 font-display text-[21px] font-semibold leading-tight tracking-[-0.02em] text-ink">{it.title}</h3>
              <p className="mt-2.5 text-[16px] leading-relaxed text-muted">{it.body}</p>
            </Reveal>
          ))}
        </div>
        <div className="mt-10 text-center">
          <LearnMore href="/security#approvals">{t("how.more")}</LearnMore>
        </div>
      </Section>

      <Section tone="mist">
        <div className="grid items-center gap-12 lg:grid-cols-2 lg:gap-20">
          <Reveal className="max-w-[520px]">
            <h2 className="display-2 text-balance">{t("browserSection.title")}</h2>
            <p className="body-lg mt-6 text-muted">{t("browserSection.body")}</p>
            <div className="mt-8"><LearnMore href="/security#keys">{t("browserSection.cta")}</LearnMore></div>
          </Reveal>
          <Reveal index={2} className="relative mx-auto flex aspect-square w-full max-w-[420px] items-center justify-center">
            <PrismGlow size={340} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <span className="absolute end-[14%] top-[16%] grid size-16 place-items-center rounded-[20px] bg-paper text-ink shadow-[0_8px_30px_rgba(0,0,0,0.08)] ring-1 ring-line">
              <Glyph name="globe" className="size-7" />
            </span>
            <Mascot pose="peek" size={300} float className="relative h-auto w-[72%]" />
          </Reveal>
        </div>
      </Section>

      <Section container="text">
        <Reveal className="flex flex-col items-center text-center">
          <h2 className="display-2">{t("cta.title")}</h2>
          <p className="lead mt-5 max-w-[620px]">{t("cta.lead")}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <PillLink href={SIGN_UP_URL} size="lg">{t("cta.primary")}</PillLink>
            <PillLink href="/docs" variant="secondary" size="lg" chevron>{t("cta.secondary")}</PillLink>
          </div>
        </Reveal>
      </Section>
    </>
  );
}
