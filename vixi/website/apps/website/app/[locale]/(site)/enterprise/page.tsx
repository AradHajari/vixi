import type { Metadata } from "next";
import dynamic from "next/dynamic";
import Link from "@vixi/ui/components/i18n/link";
import { Chevron, LearnMore, PillLink, Reveal, Section } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { Faq } from "@/components/pages/faq";
import { JsonLd, breadcrumbLd } from "@/components/seo/json-ld";
import { FeatureGrid, StatusGrid, type Feature, type Status } from "@/components/work/ent-features";
import { EntRail } from "@/components/work/ent-rail";
import { EntCta, Head, SEC } from "@/components/work/ent-sub";
import { Glyph, type GLYPH } from "@/components/work/visuals";
import { cx } from "@vixi/ui/lib/cx";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getLocale, getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import { SALES_EMAIL, WORK_PILOT_HREF, mailto } from "@/lib/work";
import "@/components/landing/landing.css";

// The films render on the server and never block the page.
const EnterpriseGallery = dynamic(() => import("@/components/work/enterprise-gallery").then((m) => m.EnterpriseGallery));

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "teams.meta");
  return pageMetadata({ locale, path: "/enterprise", title: t("title"), description: t("description"), ogTitle: t("ogTitle") });
}

type Chapter = { label: string; title: string; lead: string; features?: Feature[]; more?: string };
type Plan = { name: string; price: string; monthly?: string; for: string; body: string };

/** The chapters in order. Each plays the films that show its own features (ids in components/work/films). */
const CHAPTERS = [
  { id: "ask", films: ["ask"], glyphs: ["doc", "lock", "share", "check", "search", "bubble"] },
  { id: "delegate", films: ["teammate", "questionnaire"], glyphs: ["user", "bookmark", "calendar", "doc", "key", "receipt"] },
  { id: "safe", films: ["injection", "payment"], glyphs: ["check", "shield", "bell", "key", "lock", "x"] },
  { id: "control", films: ["offboarding", "exposure"], glyphs: ["key", "user", "doc", "tag", "send", "search"] },
  { id: "comply", films: [], glyphs: [] },
] as const satisfies ReadonlyArray<{ id: string; films: readonly string[]; glyphs: ReadonlyArray<keyof typeof GLYPH> }>;
const STEP_GLYPHS: Array<keyof typeof GLYPH> = ["share", "bubble", "shield"];

/**
 * `/enterprise`: Vixi AI for Work as one story. A hero, how it works, five chapters (Ask, Delegate, Stay safe, Control, Comply)
 * each with plain feature cards and the films that show them, "Run it your way" (cloud, dedicated, self-hosted), pricing, FAQ and CTA. The old sub-pages redirect to the matching section (next.config.ts); security and self-hosting
 * have their own pages.
 */
export default async function EnterprisePage() {
  const s = await getT("entstory");
  const t = await getT("teams.ent");
  const u = await getT("entpages");
  const w = await getT("teams");
  const locale = await getLocale();
  const ch = Object.fromEntries(CHAPTERS.map((c) => [c.id, s.raw<Chapter>(`ch.${c.id}`)])) as Record<(typeof CHAPTERS)[number]["id"], Chapter>;
  const steps = s.raw<Feature[]>("how.steps");
  const deploy = s.raw<Feature[]>("deploy.options");
  const tags = s.raw<string[]>("deploy.tags");
  const plans = t.raw<Plan[]>("pricing.plans");
  const faq = t.raw<Array<{ q: string; a: string }>>("faq.items");
  const sec = s.raw<Array<Feature & { status: Status }>>("compliance.items");
  const statusLabels = { live: t("security.live"), coming: t("security.coming"), ask: t("security.ask") };
  const sales = mailto(SALES_EMAIL, t("salesSubject"));
  const trail: Array<readonly [string, string]> = [[u("crumbs.home"), "/"], [u("crumbs.enterprise"), "/enterprise"]];
  return (
    <>
      <JsonLd data={breadcrumbLd(locale, trail)} />
      <EntRail chapters={CHAPTERS.map((c) => ({ id: c.id, label: ch[c.id].label }))} label={s("rail.label")} />

      <section className="relative overflow-hidden bg-paper" aria-labelledby="ent-title">
        <div className="container-wide flex flex-col items-center pb-10 pt-10 text-center sm:pt-14 lg:pb-14">
          <p className="animate-rise mb-4 flex items-center gap-2.5">
            <span className="eyebrow">{t("hero.eyebrow")}</span>
            <Badge tone="soon">{w("badge")}</Badge>
          </p>
          <h1 id="ent-title" className="animate-rise max-w-[16ch] font-display text-[clamp(40px,6.4vw,76px)] font-semibold leading-[1.02] tracking-[-0.038em] [text-wrap:balance]">{s("hero.title")}</h1>
          <p className="lead animate-rise mt-4 max-w-[600px]">{s("hero.lead")}</p>
          <div className="animate-rise mt-6 flex flex-wrap justify-center gap-3">
            <PillLink href={WORK_PILOT_HREF} size="lg">{t("hero.pilot")}</PillLink>
            <a href={sales} data-testid="ent-sales" className="btn-pill btn-pill-secondary btn-pill-lg">{t("hero.sales")}</a>
          </div>
          <p className="animate-rise mt-4 text-[14px] text-muted">{t("hero.note")}</p>
        </div>
      </section>

      <Section tone="mist" id="how" aria-labelledby="how-title" tight className={SEC}>
        <Reveal><Head id="how-title" title={s("how.title")} /></Reveal>
        <ol className="mt-6 grid gap-3 md:grid-cols-3 lg:gap-4">
          {steps.map((st, i) => (
            <Reveal as="li" key={st.title} index={i} inner className="rounded-[22px] bg-paper p-6 ring-1 ring-line">
              <p className="flex items-center gap-3 font-display text-[15px] font-semibold text-accent-strong tabular-nums">
                <span aria-hidden className="inline-flex size-10 items-center justify-center rounded-xl bg-mist text-ink"><Glyph name={STEP_GLYPHS[i]} className="size-5" /></span>{String(i + 1).padStart(2, "0")}
              </p>
              <h3 className="mt-4 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{st.title}</h3>
              <p className="mt-1.5 text-[16px] leading-snug text-muted">{st.body}</p>
            </Reveal>
          ))}
        </ol>
      </Section>

      {CHAPTERS.map((c, i) => {
        const cur = ch[c.id];
        const next = CHAPTERS[i + 1];
        const nextId = next ? next.id : "deploy";
        const nextTitle = next ? ch[next.id].label : s("deploy.title");
        return (
          <Section key={c.id} id={c.id} tone={i % 2 === 0 ? "paper" : "mist"} aria-labelledby={`${c.id}-title`} tight className={cx(SEC, "!scroll-mt-16")}>
            <Reveal className="mx-auto flex max-w-[760px] flex-col items-center text-center">
              <p className="text-[14px] font-semibold tabular-nums text-accent-strong">{String(i + 1).padStart(2, "0")} · {cur.label}</p>
              <h2 id={`${c.id}-title`} className="mt-3 font-display text-[clamp(34px,5vw,58px)] font-semibold leading-[1.04] tracking-[-0.034em] text-ink [text-wrap:balance]">{cur.title}</h2>
              <p className="lead mt-3 max-w-[560px]">{cur.lead}</p>
            </Reveal>
            <div className="mt-8">
              {c.id === "comply" ? (
                <>
                  <StatusGrid items={sec} labels={statusLabels} />
                  <p className="mt-5 flex flex-wrap justify-center gap-x-6 gap-y-1 text-center">
                    <LearnMore href="/enterprise/security">{cur.more ?? ""}</LearnMore>
                    <LearnMore href="/trust">{t("security.trustLink")}</LearnMore>
                  </p>
                </>
              ) : <FeatureGrid items={cur.features ?? []} glyphs={[...c.glyphs]} />}
            </div>
            {c.films.length > 0 && (
              <div className="mt-10">
                <p className="mb-4 text-center text-[13px] font-semibold uppercase tracking-[0.08em] text-muted">{s("watch")}</p>
                <EnterpriseGallery only={[...c.films]} />
              </div>
            )}
            <Link href={`/enterprise#${nextId}`} className="group mt-10 flex items-center justify-between gap-4 rounded-[22px] bg-ink px-6 py-5 text-paper transition-opacity hover:opacity-90 sm:px-8">
              <span><span className="block text-[13px] font-medium opacity-70">{s("nextLabel")}</span><span className="block font-display text-[clamp(20px,2.4vw,28px)] font-semibold tracking-[-0.022em]">{nextTitle}</span></span>
              <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-paper/15 transition-transform group-hover:translate-y-0.5"><svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M6 13l6 6 6-6" /></svg></span>
            </Link>
          </Section>
        );
      })}

      <Section id="deploy" tone="mist" aria-labelledby="deploy-title" tight className={cx(SEC, "!scroll-mt-16")}>
        <Reveal><Head id="deploy-title" title={s("deploy.title")} lead={s("deploy.lead")} /></Reveal>
        <ul className="mt-6 grid gap-3 md:grid-cols-3 lg:gap-4">
          {deploy.map((d, i) => (
            <Reveal as="li" key={d.title} index={i} inner className="flex flex-col rounded-[22px] bg-paper p-6 ring-1 ring-line">
              <span className="w-fit rounded-full bg-mist px-2.5 py-1 text-[12.5px] font-semibold text-muted">{tags[i]}</span>
              <h3 className="mt-3 font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{d.title}</h3>
              <p className="mt-1.5 text-[16px] leading-snug text-muted">{d.body}</p>
            </Reveal>
          ))}
        </ul>
        <p className="mt-5 text-center"><LearnMore href="/enterprise/self-hosting">{s("deploy.more")}</LearnMore></p>
      </Section>

      <Section tone="mist" id="pricing" aria-labelledby="pricing-title" tight className={SEC}>
        <Reveal><Head id="pricing-title" title={t("pricing.title")} lead={t("pricing.lead")} /></Reveal>
        <ul className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          {plans.map((p, i) => (
            <Reveal as="li" key={p.name} index={i} inner className={cx("flex flex-col rounded-[22px] bg-paper p-5", i === 2 ? "shadow-[var(--shadow)] ring-1 ring-ink/15" : "ring-1 ring-line")}>
              <h3 className="font-display text-[19px] font-semibold tracking-[-0.02em] text-ink">{p.name}</h3>
              <p className="mt-3 flex flex-wrap items-baseline gap-x-1.5">
                <span className="font-display text-[32px] font-semibold leading-none tracking-[-0.04em] text-ink tabular-nums">{p.price}</span>
                {p.price.startsWith("$") && <span className="text-[12px] text-muted">{t("pricing.per")}</span>}
              </p>
              <p className="mt-3 text-[13.5px] leading-snug text-muted">{p.for}</p>
            </Reveal>
          ))}
        </ul>
        <p className="mt-5 flex flex-wrap justify-center gap-x-6 gap-y-1 text-center">
          <LearnMore href="/pricing#work">{t("pricing.full")}</LearnMore>
          <LearnMore href="/trust">{t("security.trustLink")}</LearnMore>
        </p>
      </Section>

      <Section container="text" id="faq" tight className={SEC}>
        <div className="mb-6"><Head id="faq-title" title={t("faq.title")} /></div>
        <Faq items={[1, 6, 5, 7, 4, 2].map((i) => faq[i])} />
      </Section>

      <EntCta />
    </>
  );
}
