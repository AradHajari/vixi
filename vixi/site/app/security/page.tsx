import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Faq } from "@/components/marketing/faq";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, PillLink, Section, SectionHeading } from "@/components/marketing/section";
import { Mascot, PrismGlow } from "@/components/brand/mascot";
import { FeatureRow } from "@/components/pages/feature-row";
import { Glyph, type GlyphName } from "@/components/pages/glyphs";
import { ApprovalCard, MemoryList, ModeDial, PrivateVisual, VaultVisual } from "@/components/pages/security-visuals";
import { JsonLd, breadcrumbLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { REPO_URL, SECURITY_EMAIL, SIGN_UP_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.security.meta");
  return pageMetadata({ path: "/security", title: t("title"), description: t("description") });
}

type Item = { title: string; body: string };
const PILLAR_ICONS: GlyphName[] = ["dial", "server", "key", "brain"];
const DATA_ICONS: GlyphName[] = ["bag", "spark", "trash"];

export default async function SecurityPage() {
  const t = await getTranslations("pages.security");
  const pillars = t.raw("pillars") as Array<Item & { href: string }>;
  const modes = t.raw("modes.items") as Array<{ name: string; body: string }>;
  const memoryCards = t.raw("memory.cards") as Item[];
  const data = t.raw("data.items") as Item[];

  return (
    <>
      <JsonLd data={breadcrumbLd([{ name: "Vixi AI", path: "/" }, { name: t("meta.title"), path: "/security" }])} />

      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-10 pb-16 pt-14 sm:pt-20 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)] lg:pb-24 lg:pt-24">
          <div>
            <p className="eyebrow mb-4 animate-rise">{t("hero.eyebrow")}</p>
            <h1 className="display-1 max-w-[13ch] text-balance animate-rise lg:text-[clamp(64px,6vw,88px)]">{t("hero.title")}</h1>
            <p className="lead mt-6 max-w-[640px] animate-rise">{t("hero.lead")}</p>
          </div>
          <div className="relative mx-auto flex size-[240px] items-center justify-center sm:size-[300px] lg:size-[320px]">
            <PrismGlow size={300} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="shield" size={320} priority float className="relative h-auto w-full" />
          </div>
        </div>
        <div className="container-wide pb-16 lg:pb-24">
          <div className="grid gap-px overflow-hidden rounded-[28px] bg-line ring-1 ring-line sm:grid-cols-2 lg:grid-cols-4">
            {pillars.map((p, i) => (
              <Link key={p.href} href={p.href} className="group flex gap-3 bg-paper p-6 transition-colors hover:bg-cloud">
                <Glyph name={PILLAR_ICONS[i] ?? "shield"} className="mt-0.5 size-5 text-ink transition-colors group-hover:text-iris" />
                <span className="min-w-0">
                  <span className="block font-display text-[19px] font-semibold leading-tight tracking-[-0.015em] text-ink">{p.title}</span>
                  <span className="mt-1.5 block text-[15px] leading-snug text-muted">{p.body}</span>
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Approvals */}
      <Section tone="mist" id="approvals" className="scroll-mt-14">
        <FeatureRow
          title={t("approvals.title")}
          body={t("approvals.body")}
          checks={t.raw("approvals.checks") as string[]}
          visual={<ApprovalCard s={t.raw("approvals.card") as Parameters<typeof ApprovalCard>[0]["s"]} />}
        />
        <div className="mt-24 grid items-center gap-12 lg:mt-32 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-20">
          <Reveal className="max-w-[540px]">
            <h2 className="text-balance font-display text-[clamp(34px,4.2vw,54px)] font-semibold leading-[1.06] tracking-[-0.032em] text-ink">{t("modes.title")}</h2>
            <p className="body-lg mt-6 text-muted">{t("modes.lead")}</p>
            <dl className="mt-8 space-y-6">
              {modes.map((m) => (
                <div key={m.name} className="border-s-2 border-line ps-5">
                  <dt className="text-[17px] font-semibold text-ink">{m.name}</dt>
                  <dd className="mt-1 text-[16px] leading-relaxed text-muted">{m.body}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-8 text-[14.5px] leading-relaxed text-muted">{t("modes.note")}</p>
          </Reveal>
          <Reveal index={2}>
            <ModeDial modes={modes.map((m) => m.name)} s={t.raw("modes.dial") as Parameters<typeof ModeDial>[0]["s"]} />
          </Reveal>
        </div>
      </Section>

      {/* Your own private Vixi */}
      <Section id="private" className="scroll-mt-14">
        <FeatureRow
          reverse
          title={t("private.title")}
          body={t("private.body")}
          checks={t.raw("private.checks") as string[]}
          visual={<PrivateVisual s={t.raw("private.visual") as Parameters<typeof PrivateVisual>[0]["s"]} />}
        />
      </Section>

      {/* Keys and logins */}
      <Section tone="mist" id="keys" className="scroll-mt-14">
        <FeatureRow
          title={t("keys.title")}
          body={t("keys.body")}
          checks={t.raw("keys.checks") as string[]}
          visual={<VaultVisual s={t.raw("keys.visual") as Parameters<typeof VaultVisual>[0]["s"]} />}
        />
      </Section>

      {/* Memory */}
      <Section id="memory" className="scroll-mt-14">
        <Reveal><SectionHeading title={t("memory.title")} lead={t("memory.lead")} /></Reveal>
        <div className="mt-14 grid gap-5 md:grid-cols-2 lg:mt-20">
          {memoryCards.map((c, i) => (
            <Reveal key={c.title} index={i} inner className="lp-card-mist flex flex-col p-8 sm:p-10">
              <Glyph name={i === 0 ? "eye" : "pencil"} className="size-6 text-ink" />
              <h3 className="mt-5 font-display text-[clamp(22px,2.2vw,26px)] font-semibold tracking-[-0.02em] text-ink">{c.title}</h3>
              <p className="mt-2.5 text-[16.5px] leading-relaxed text-muted">{c.body}</p>
              {i === 1 && (
                <div className="mt-7 rounded-[22px] bg-paper p-2 ring-1 ring-line">
                  <MemoryList s={t.raw("memory.visual") as Parameters<typeof MemoryList>[0]["s"]} />
                </div>
              )}
              {i === 0 && (
                <div className="mt-7 flex flex-1 items-end justify-center">
                  <Mascot pose="memory" size={180} className="h-auto w-[160px]" />
                </div>
              )}
            </Reveal>
          ))}
        </div>
      </Section>

      {/* Self-host and open source */}
      <Section tone="ink" id="self-host" className="scroll-mt-14">
        <div className="grid gap-5 md:grid-cols-2">
          <Reveal inner className="flex flex-col rounded-[28px] bg-mist p-8 ring-1 ring-line sm:p-11">
            <Glyph name="server" className="size-7 text-ink" />
            <h2 className="mt-6 font-display text-[clamp(28px,3vw,38px)] font-semibold leading-tight tracking-[-0.028em] text-ink">{t("selfhost.title")}</h2>
            <p className="body-lg mt-4 text-muted">{t("selfhost.body")}</p>
            <div className="mt-auto pt-8"><LearnMore href="/docs/self-host">{t("selfhost.cta")}</LearnMore></div>
          </Reveal>
          <Reveal index={1} inner className="flex flex-col rounded-[28px] bg-mist p-8 ring-1 ring-line sm:p-11">
            <Glyph name="github" className="size-7 text-ink" />
            <h2 className="mt-6 font-display text-[clamp(28px,3vw,38px)] font-semibold leading-tight tracking-[-0.028em] text-ink">{t("openSource.title")}</h2>
            <p className="body-lg mt-4 text-muted">{t("openSource.body")}</p>
            <div className="mt-auto pt-8"><LearnMore href={REPO_URL}>{t("openSource.cta")}</LearnMore></div>
          </Reveal>
        </div>
      </Section>

      {/* Data */}
      <Section tone="mist" id="data" className="scroll-mt-14">
        <Reveal><SectionHeading title={t("data.title")} /></Reveal>
        <div className="mt-14 grid gap-5 md:grid-cols-3 lg:mt-20">
          {data.map((d, i) => (
            <Reveal key={d.title} index={i} inner className="rounded-[28px] bg-paper p-8 ring-1 ring-line sm:p-9">
              <Glyph name={DATA_ICONS[i] ?? "check"} className="size-6 text-ink" />
              <h3 className="mt-5 font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">{d.title}</h3>
              <p className="mt-2.5 text-[16px] leading-relaxed text-muted">{d.body}</p>
            </Reveal>
          ))}
        </div>
        <div className="mt-10 text-center"><LearnMore href="/privacy">{t("data.more")}</LearnMore></div>
      </Section>

      {/* Trust center + disclosure */}
      <Section tight>
        <div className="grid gap-5 md:grid-cols-2">
          <Link href="/trust" className="card-lift group icon-host flex items-center gap-5 rounded-[24px] bg-mist p-7 sm:p-8">
            <span className="min-w-0 flex-1">
              <span className="block font-display text-[19px] font-semibold tracking-[-0.015em] text-ink">{t("trust.title")}</span>
              <span className="mt-1 block text-[15px] text-muted">{t("trust.body")}</span>
            </span>
            <span className="link-more shrink-0">{t("trust.cta")}</span>
          </Link>
          <div id="disclosure" className="scroll-mt-24 rounded-[24px] bg-mist p-7 sm:p-8">
            <p className="font-display text-[19px] font-semibold tracking-[-0.015em] text-ink">{t("disclosure.title")}</p>
            <p className="mt-1 text-[15px] leading-relaxed text-muted">
              {t.rich("disclosure.body", { email: () => <a href={`mailto:${SECURITY_EMAIL}`} className="text-iris underline underline-offset-2">{SECURITY_EMAIL}</a> })}
            </p>
          </div>
        </div>
      </Section>

      {/* FAQ */}
      <Section container="text">
        <Reveal><SectionHeading title={t("faq.title")} /></Reveal>
        <div className="mt-12"><Faq items={t.raw("faq.items") as Array<{ q: string; a: string }>} /></div>
      </Section>

      {/* CTA */}
      <Section tone="mist" container="text">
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
