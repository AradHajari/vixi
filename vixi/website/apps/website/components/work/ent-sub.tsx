import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import Link from "@vixi/ui/components/i18n/link";
import { Chevron, LearnMore, PillLink, Reveal, Section } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { JsonLd, breadcrumbLd } from "@/components/seo/json-ld";
import { Example, FlowVisual, LifecycleVisual, OrgVisual } from "@/components/work/ent-parts";
import { Glyph, Sheet, TwoKeyVisual, type GLYPH } from "@/components/work/visuals";
import { ENT_SLUGS, type EntSlug } from "@vixi/ui/lib/brand";
import { cx } from "@vixi/ui/lib/cx";
import { getLocale, getT } from "@/lib/i18n/server";
import { SALES_EMAIL, WORK_PILOT_HREF, mailto } from "@/lib/work";
import "@/components/landing/landing.css";

/* Shared parts of the Enterprise pages: breadcrumb, local sub-nav, hero, capability blocks, gallery, related and CTA. Server-only. */

const EnterpriseGallery = dynamic(() => import("@/components/work/enterprise-gallery").then((m) => m.EnterpriseGallery));

export const ENT_GLYPH: Record<EntSlug, keyof typeof GLYPH> = { knowledge: "search", teammates: "user", safety: "shield", admin: "key", workflows: "share", solutions: "tag" };
export const entHref = (slug: EntSlug | "overview") => (slug === "overview" ? "/enterprise" : `/enterprise/${slug}`);

/** Compact section padding and heading for the Enterprise pages (the default tight section is 192 px of air). */
export const SEC = "!py-10 sm:!py-12";
export function Head({ id, title, lead }: { id: string; title: string; lead?: string }) {
  return (
    <div className="mx-auto flex max-w-[720px] flex-col items-center text-center">
      <h2 id={id} className="font-display text-[clamp(28px,3.4vw,42px)] font-semibold leading-[1.08] tracking-[-0.03em] text-ink [text-wrap:balance]">{title}</h2>
      {lead && <p className="mt-3 text-[17px] leading-snug text-muted">{lead}</p>}
    </div>
  );
}

function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="mt-3 space-y-1.5">
      {items.map((x) => (
        <li key={x} className="flex gap-2.5 text-[14.5px] leading-snug text-ink">
          <Glyph name="check" className="mt-px size-4 shrink-0 text-iris" /><span>{x}</span>
        </li>
      ))}
    </ul>
  );
}

type Row = { t: string; tag?: string };
type Block = { title: string; body: string; bullets: string[]; sheet?: { title: string; rows: Row[]; chips?: string[] } };

export async function EntHeader({ current, title, eyebrow, lead, crumb, children, note }: { current: EntSlug | "overview"; title: string; eyebrow: string; lead: string; crumb?: string; children?: ReactNode; note?: string }) {
  const t = await getT("entpages");
  const w = await getT("teams");
  const te = await getT("teams.ent");
  const locale = await getLocale();
  const sales = mailto(SALES_EMAIL, te("salesSubject"));
  const items = ["overview", ...ENT_SLUGS] as const;
  const trail: Array<readonly [string, string]> = [[t("crumbs.home"), "/"], [t("crumbs.enterprise"), "/enterprise"]];
  if (current !== "overview") trail.push([crumb ?? t(`nav.${current}`), entHref(current)]);
  return (
    <section className="relative overflow-hidden bg-paper" aria-labelledby="ent-title">
      <JsonLd data={breadcrumbLd(locale, trail)} />
      <div className="container-wide pt-4 sm:pt-5">
        <nav aria-label={t("crumbs.label")} className="mb-3 text-[13px] text-muted">
          <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {trail.map(([label, href], i) => (
              <li key={href} className="flex items-center gap-2">
                {i > 0 && <span aria-hidden>/</span>}
                {i < trail.length - 1 ? <Link href={href} className="hover:text-ink hover:underline">{label}</Link> : <span aria-current="page" className="text-ink">{label}</span>}
              </li>
            ))}
          </ol>
        </nav>
        <nav aria-label={t("nav.label")} data-ent-subnav className="-mx-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
          <ul className="flex w-max gap-1.5 sm:w-auto sm:flex-wrap">
            {items.map((s) => (
              <li key={s}>
                <Link href={entHref(s)} aria-current={s === current ? "page" : undefined}
                  className={cx("inline-flex h-9 items-center whitespace-nowrap rounded-full px-3.5 text-[14px] font-medium ring-1 ring-inset transition-colors", s === current ? "bg-ink text-paper ring-ink" : "bg-paper text-ink ring-line hover:bg-mist")}>
                  {t(`nav.${s}`)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className="container-wide flex flex-col items-center pb-8 pt-7 text-center sm:pt-9 lg:pb-10">
        <p className="animate-rise mb-3 flex items-center gap-2.5">
          <span className="eyebrow">{eyebrow}</span>
          <Badge tone="soon">{w("badge")}</Badge>
        </p>
        <h1 id="ent-title" className="animate-rise max-w-[20ch] font-display text-[clamp(34px,5vw,56px)] font-semibold leading-[1.05] tracking-[-0.032em] [text-wrap:balance]">{title}</h1>
        <p className="lead animate-rise mt-3 max-w-[620px]">{lead}</p>
        {children}
        <div className="animate-rise mt-5 flex flex-wrap justify-center gap-3">
          <PillLink href={WORK_PILOT_HREF} size="lg">{te("hero.pilot")}</PillLink>
          <a href={sales} data-testid="ent-sales" className="btn-pill btn-pill-secondary btn-pill-lg">{te("hero.sales")}</a>
        </div>
        {note && <p className="animate-rise mt-4 text-[14px] text-muted">{note}</p>}
      </div>
    </section>
  );
}

export function BlockSheet({ sheet }: { sheet: NonNullable<Block["sheet"]> }) {
  return (
    <Sheet className="overflow-hidden">
      <p className="border-b border-line bg-cloud px-4 py-2.5 text-[13px] font-medium text-muted sm:px-5">{sheet.title}</p>
      {sheet.rows.length > 0 && (
        <ul className="divide-y divide-line">
          {sheet.rows.map((r) => (
            <li key={r.t} className="flex items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
              <span className="min-w-0 text-[14.5px] font-medium text-ink">{r.t}</span>
              {r.tag && <span className="shrink-0 rounded-full bg-mist px-2.5 py-1 text-[12.5px] font-medium text-muted">{r.tag}</span>}
            </li>
          ))}
        </ul>
      )}
      {sheet.chips && (
        <ul className="flex flex-wrap gap-1.5 px-4 py-3.5 sm:px-5">
          {sheet.chips.map((c) => <li key={c} className="rounded-full bg-mist px-3 py-1.5 text-[13.5px] font-medium text-ink">{c}</li>)}
        </ul>
      )}
    </Sheet>
  );
}

export function CapabilityBlock({ block, visual, index, wide }: { block: Block; visual?: ReactNode; index: number; wide?: boolean }) {
  return (
    <Reveal as="li" index={index % 2} inner className={cx("rounded-[24px] bg-mist p-5 sm:p-6", wide ? "grid items-center gap-5 lg:col-span-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-10" : "flex flex-col")}>
      <div>
        <h3 className="font-display text-[clamp(20px,2vw,25px)] font-semibold leading-[1.15] tracking-[-0.024em] text-ink [text-wrap:balance]">{block.title}</h3>
        <p className="mt-2 text-[15.5px] leading-snug text-muted">{block.body}</p>
        <Bullets items={block.bullets} />
      </div>
      <div className={cx("min-w-0", !wide && "mt-auto pt-5")}>{visual ?? (block.sheet && <BlockSheet sheet={block.sheet} />)}</div>
    </Reveal>
  );
}

export async function GallerySection({ films, lead }: { films: string[]; lead: string }) {
  const t = await getT("entpages");
  return (
    <Section tone="mist" id="gallery" aria-labelledby="gallery-title" tight className={SEC}>
      <Reveal><Head id="gallery-title" title={t("ui.galleryTitle")} lead={lead} /></Reveal>
      <div className="mt-6"><EnterpriseGallery only={films} /></div>
    </Section>
  );
}

export async function RelatedSection({ current }: { current: EntSlug }) {
  const t = await getT("entpages");
  const i = ENT_SLUGS.indexOf(current);
  const picks = [1, 2, 3].map((k) => ENT_SLUGS[(i + k) % ENT_SLUGS.length]);
  return (
    <Section id="related" aria-labelledby="related-title" tight className={SEC}>
      <h2 id="related-title" className="font-display text-[clamp(22px,2.4vw,28px)] font-semibold tracking-[-0.026em] text-ink">{t("ui.related")}</h2>
      <ul className="mt-5 grid gap-3 sm:grid-cols-3">
        {picks.map((s) => (
          <li key={s}>
            <Link href={entHref(s)} className="group flex h-full items-center gap-3 rounded-[20px] bg-mist p-4 transition-colors hover:bg-cloud sm:flex-col sm:items-start sm:gap-0">
              <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-paper text-ink"><Glyph name={ENT_GLYPH[s]} className="size-[18px]" /></span>
              <span className="min-w-0 flex-1 sm:mt-3">
                <span className="block text-[16.5px] font-semibold tracking-[-0.014em] text-ink">{t(`nav.${s}`)}</span>
                <span className="mt-1 hidden text-[14px] leading-snug text-muted sm:block">{t(`overview.cards.${s}`)}</span>
              </span>
              <Chevron className="text-muted sm:hidden" />
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export async function EntCta() {
  const te = await getT("teams.ent");
  const t = await getT("entpages");
  const sales = mailto(SALES_EMAIL, te("salesSubject"));
  return (
    <Section tone="mist" tight id="contact" className={SEC}>
      <Reveal className="flex flex-col items-center gap-5 text-center lg:flex-row lg:justify-between lg:text-start">
        <div>
          <h2 className="font-display text-[clamp(26px,3vw,38px)] font-semibold leading-[1.1] tracking-[-0.03em] text-ink">{t("ui.ctaTitle")}</h2>
          <p className="mt-2 text-[17px] text-muted">{t("ui.ctaLead")}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <Link href={WORK_PILOT_HREF} className="btn-pill btn-pill-primary btn-pill-lg">{te("cta.pilot")}</Link>
          <a href={sales} className="btn-pill btn-pill-secondary btn-pill-lg">{te("cta.sales")}</a>
        </div>
      </Reveal>
    </Section>
  );
}

type PageCfg = { example: string; films: string[]; visuals?: Partial<Record<number, "twoKey" | "lifecycle" | "org" | "flow">>; status?: boolean; kits?: boolean };
export const ENT_PAGE_CFG: Record<Exclude<EntSlug, "solutions">, PageCfg> = {
  knowledge: { example: "knowledge", films: ["questionnaire", "ask", "exposure"], visuals: { 0: "twoKey" } },
  teammates: { example: "teammates", films: ["teammate"], visuals: { 0: "lifecycle" } },
  safety: { example: "safety", films: ["injection", "payment"], status: true },
  admin: { example: "admin", films: ["offboarding"], visuals: { 0: "org" } },
  workflows: { example: "flows", films: ["questionnaire"], visuals: { 0: "flow" }, kits: true },
};

/** One capability page (knowledge, teammates, safety, admin, workflows): hero, how it helps + example, blocks, films, related, CTA. */
export async function EntCapabilityPage({ slug }: { slug: Exclude<EntSlug, "solutions"> }) {
  const cfg = ENT_PAGE_CFG[slug];
  const t = await getT(`entpages.${slug}`);
  const u = await getT("entpages");
  const te = await getT("teams.ent");
  const w = await getT("teams");
  const blocks = t.raw<Block[]>("blocks");
  const visual = (k?: string): ReactNode => {
    if (k === "twoKey") return <TwoKeyVisual t={w.sub("twoKey")} />;
    if (k === "lifecycle") return <LifecycleVisual t={te.sub("teammates.life")} />;
    if (k === "org") return <OrgVisual t={te.sub("org")} />;
    if (k === "flow") return <FlowVisual t={te.sub("flows")} />;
    return undefined;
  };
  const sec = te.raw<Array<{ title: string; body: string; status: "live" | "coming" | "ask" }>>("security.items");
  const statusLabel = { live: te("security.live"), coming: te("security.coming"), ask: te("security.ask") };
  const kits = w.raw<Array<{ title: string; body: string }>>("kits.items");
  return (
    <>
      <EntHeader current={slug} title={t("hero.title")} eyebrow={t("hero.eyebrow")} lead={t("hero.lead")} />
      <Section tone="mist" id="how" aria-labelledby="how-title" tight className={SEC}>
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:gap-14">
          <Reveal>
            <h2 id="how-title" className="font-display text-[clamp(28px,3.4vw,42px)] font-semibold leading-[1.08] tracking-[-0.03em] text-ink">{u("ui.how")}</h2>
            <p className="lead mt-3 max-w-[480px]">{t("how")}</p>
          </Reveal>
          <Reveal index={1}><p className="sr-only">{u("ui.example")}</p><Example t={te} base={cfg.example} /></Reveal>
        </div>
      </Section>
      <Section id="capabilities" aria-label={t("hero.eyebrow")} tight className={SEC}>
        <ol className="grid gap-4 lg:grid-cols-2">
          {blocks.map((b, i) => {
            const v = visual(cfg.visuals?.[i]);
            const rest = blocks.length - (cfg.visuals?.[0] ? 1 : 0);
            return <CapabilityBlock key={b.title} block={b} index={i} visual={v} wide={!!v || (i === blocks.length - 1 && rest % 2 === 1)} />;
          })}
        </ol>
      </Section>
      {cfg.kits && (
        <Section tone="mist" id="kits" aria-labelledby="kits-title" tight className={SEC}>
          <Reveal><Head id="kits-title" title={u("ui.kitsTitle")} lead={u("ui.kitsLead")} /></Reveal>
          <ol className="mt-6 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5 lg:gap-4">
            {kits.map((k, i) => (
              <li key={k.title} className="flex flex-col rounded-[18px] bg-paper p-3.5 ring-1 ring-line sm:p-4">
                <span className="font-display text-[13px] font-semibold text-muted tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="mt-1 text-[15.5px] font-semibold leading-tight tracking-[-0.012em] text-ink">{k.title}</h3>
                <p className="mt-1.5 text-[12.5px] leading-snug text-muted sm:text-[13.5px]">{k.body}</p>
              </li>
            ))}
          </ol>
        </Section>
      )}
      {cfg.status && (
        <Section id="status" aria-labelledby="status-title" tight className={SEC}>
          <h2 id="status-title" className="text-center text-[13px] font-semibold uppercase tracking-[0.08em] text-muted">{u("ui.statusTitle")}</h2>
          <ul className="mt-4 flex flex-wrap justify-center gap-2">
            {sec.map((it) => (
              <li key={it.title} title={it.body} className="inline-flex items-center gap-2 rounded-full bg-mist px-3.5 py-1.5 text-[14px] text-ink">
                <span className="font-medium">{it.title}</span>
                <span className={cx("text-[12px]", it.status === "live" ? "text-success-text" : "text-muted")}>{statusLabel[it.status]}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 flex flex-wrap justify-center gap-x-5 gap-y-1 text-[14px]">
            <LearnMore href="/trust">{te("security.trustLink")}</LearnMore>
            <LearnMore href="/security">{te("security.link")}</LearnMore>
          </p>
        </Section>
      )}
      <GallerySection films={cfg.films} lead={t("galleryLead")} />
      <RelatedSection current={slug} />
      <EntCta />
    </>
  );
}
