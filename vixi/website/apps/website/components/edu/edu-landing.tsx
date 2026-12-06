/**
 * The education pages: `/education` (hub), `/for/students`, `/for/teachers`, `/for/schools`. One template, after
 * StudyFetch's landing anatomy in our brand (docs/education/research, BRAND.md):
 *   hero (claim + 2 CTAs + a fan of product cards) → trust strip → [hub: three entry cards] → watch a real run
 *   (recorded loop, or the live demo until it exists) → tabbed tools with live demos on a tilted pastel deck →
 *   everything on the page (#features) → the page's own section (study mode / teacher control / privacy + rollout)
 *   → proof band → example requests → FAQ → final CTA → the other education pages.
 * /for/schools is a contact page (a school deployment is set up with our team): no run, no tool tabs, no examples, and
 * its final CTA is the #contact block (an email to sales) instead of a signup.
 * Structure: lib/edu.ts. Copy: messages eduSite.*.
 */
import Link from "@vixi/ui/components/i18n/link";
import type { ReactNode } from "react";
import { Mascot } from "@vixi/ui/components/brand/mascot-image";
import { EduDemo } from "@/components/demos/lazy";
import { Chevron, PillLink, Reveal, Section } from "@/components/marketing";
import { Faq } from "@/components/pages/faq";
import { EDU_STRUCT, eduPath, type EduPageId, type EduStruct } from "@/lib/edu";
import type { Translator } from "@vixi/ui/lib/i18n/format";
import { getLocale, getT } from "@/lib/i18n/server";
import { JsonLd, breadcrumbLd } from "@/components/seo/json-ld";
import { cx } from "@vixi/ui/lib/cx";
import { EduPlay } from "./edu-play";
import { GlyphTile, type EduGlyph } from "./glyphs";
import { HeroFan } from "./hero-fan";
import { RunVideo } from "./run-video";
import { ToolTabs, type ToolTab } from "./tool-tabs";
import { toolStyle, type Tool } from "./tool";
import "./edu-site.css";

type Copy = Translator;

function Hero({ s, c, cm, tr }: { s: EduStruct; c: Copy; cm: Copy; tr: Translator }) {
  const secondaryIsAnchor = s.hero.secondary.startsWith("#");
  return (
    <section className="relative overflow-hidden bg-paper">
      <div className="container-wide grid items-center gap-10 pb-14 pt-12 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,500px)] lg:gap-12 lg:pb-24 lg:pt-24">
        <div className="animate-rise">
          <p className="eyebrow mb-4">{c("hero.eyebrow")}</p>
          <h1 className="display-1 max-w-[15ch]">{c("hero.title")}</h1>
          <p className="lead mt-6 max-w-[620px]">{c("hero.lead")}</p>
          <div className="mt-9 flex flex-wrap gap-3">
            <PillLink href={s.hero.primary} size="lg">{c("hero.primary")}</PillLink>
            {secondaryIsAnchor
              ? <a href={s.hero.secondary} className="btn-pill btn-pill-secondary btn-pill-lg">{c("hero.secondary")}<Chevron className="ms-0.5 rotate-90 rtl:-rotate-90" /></a>
              : <Link href={s.hero.secondary} className="btn-pill btn-pill-secondary btn-pill-lg">{c("hero.secondary")}<Chevron className="ms-0.5" /></Link>}
          </div>
          <p className="mt-5 text-[14px] text-muted">{c("hero.note")}</p>
        </div>
        <div className="animate-fade">
          <HeroFan kinds={s.hero.fan} t={tr} pose={s.pose} />
        </div>
      </div>
      <TrustStrip items={c.raw<string[]>("trust")} label={cm("trustLabel")} />
    </section>
  );
}

const TRUST_GLYPHS: EduGlyph[] = ["notes", "policy", "lms", "capture"];

function TrustStrip({ items, label }: { items: string[]; label: string }) {
  return (
    <div className="container-wide pb-14 lg:pb-20">
      <ul aria-label={label} className="grid gap-x-8 gap-y-5 border-y border-line py-6 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((x, i) => (
          <li key={x} className="flex items-center gap-3 text-[15px] leading-snug text-ink">
            <GlyphTile g={TRUST_GLYPHS[i % 4]} size={32} className="rounded-[10px]" />
            <span>{x}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Entry({ c }: { c: Copy }) {
  const ENTRIES: Array<{ id: "students" | "teachers" | "schools"; glyph: EduGlyph; tool: Tool }> = [
    { id: "students", glyph: "cards", tool: "cards" }, { id: "teachers", glyph: "grade", tool: "grade" }, { id: "schools", glyph: "class", tool: "notes" },
  ];
  return (
    <Section tone="paper" tight id="who" className="!pt-0">
      <Reveal className="max-w-[760px]"><h2 className="display-2">{c("entry.title")}</h2><p className="lead mt-5">{c("entry.lead")}</p></Reveal>
      <ul className="mt-10 grid gap-5 md:grid-cols-3 lg:mt-14">
        {ENTRIES.map((e, i) => (
          <Reveal as="li" key={e.id} index={i} inner className="flex">
            <Link href={eduPath(e.id)} style={toolStyle(e.tool)} className="card-lift group flex w-full flex-col rounded-[30px] bg-paper p-7 ring-1 ring-line sm:p-8">
              <GlyphTile g={e.glyph} tool={e.tool} size={44} />
              <h3 className="mt-6 font-display text-[26px] font-semibold tracking-[-0.025em] text-ink">{c(`entry.${e.id}.title`)}</h3>
              <p className="mt-2.5 text-[16.5px] leading-relaxed text-muted">{c(`entry.${e.id}.body`)}</p>
              <ul className="mt-5 space-y-2 text-[15px]">
                {c.raw<string[]>(`entry.${e.id}.points`).map((p) => (
                  <li key={p} className="flex gap-2.5"><span aria-hidden className="tool-dot mt-[9px] size-1.5 shrink-0 rounded-full" /><span className="text-ink">{p}</span></li>
                ))}
              </ul>
              <span className="link-more mt-auto pt-7 text-[16px]"><span>{c(`entry.${e.id}.link`)}</span><Chevron /></span>
            </Link>
          </Reveal>
        ))}
      </ul>
    </Section>
  );
}

function WatchRun({ s, c, cm }: { s: EduStruct; c: Copy; cm: Copy }) {
  if (!s.run) return null;
  const fb = s.run.fallback;
  // The caption describes the recorded run without counts, so it also fits the live demo it falls back to.
  const caption = c("run.caption");
  const fallback = "film" in fb ? <EduDemo id={fb.film} /> : <div className="mx-auto max-w-[760px]"><EduPlay id={fb.play} lazy={false} /></div>;
  return (
    <Section tone="mist" id="demo">
      <Reveal className="mx-auto flex max-w-[820px] flex-col items-center text-center">
        <p className="eyebrow mb-3">{cm("runEyebrow")}</p>
        <h2 className="display-2">{c("run.title")}</h2>
        <p className="lead mt-5 max-w-[680px]">{c("run.lead")}</p>
      </Reveal>
      <div className="mt-10 lg:mt-14">
        <RunVideo run={s.run.id} label={c("run.title")} ccLabel={cm("runCaptions")} fallback={fallback} />
      </div>
      <p className="mx-auto mt-6 max-w-[680px] text-center text-[15px] leading-relaxed text-muted">{caption}</p>
    </Section>
  );
}

function Tools({ s, c, cm }: { s: EduStruct; c: Copy; cm: Copy }) {
  if (!s.tabs.length) return null;
  const items: ToolTab[] = s.tabs.map((x) => ({
    ...x,
    label: cm(`tools.${x.id}.label`),
    eyebrow: cm(`tools.${x.id}.eyebrow`),
    title: cm(`tools.${x.id}.title`),
    body: cm(`tools.${x.id}.body`),
    points: cm.raw<string[]>(`tools.${x.id}.points`),
  }));
  return (
    <Section tone="paper" id="tools" className="overflow-hidden">
      <Reveal className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)] lg:items-end lg:gap-16">
        <div><p className="eyebrow mb-3">{cm("toolsEyebrow")}</p><h2 className="display-2 max-w-[15ch]">{c("tools.title")}</h2></div>
        <p className="lead lg:pb-2">{c("tools.lead")}</p>
      </Reveal>
      <div className="mt-10 lg:mt-14">
        <ToolTabs items={items} label={cm("toolsLabel")} primary={{ href: s.hero.primary, label: cm("getStarted") }} />
      </div>
    </Section>
  );
}

function Features({ s, c }: { s: EduStruct; c: Copy }) {
  if (!s.features.length) return null;
  const items = c.raw<Array<{ title: string; body: string }>>("features.items");
  return (
    <Section tone="mist" id="features">
      <Reveal className="mx-auto max-w-[820px] text-center"><h2 className="display-2">{c("features.title")}</h2><p className="lead mt-5">{c("features.lead")}</p></Reveal>
      <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:mt-16 lg:grid-cols-3 lg:gap-5">
        {s.features.map((f, i) => (
          <Reveal as="li" key={i} index={i % 3} inner className="flex flex-col rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-8">
            <GlyphTile g={f.glyph} tool={f.tool} size={42} />
            <h3 className="mt-5 font-display text-[21px] font-semibold leading-snug tracking-[-0.02em] text-ink">{items[i].title}</h3>
            <p className="mt-2 text-[16px] leading-relaxed text-muted">{items[i].body}</p>
          </Reveal>
        ))}
      </ul>
    </Section>
  );
}

function CheckList({ items, className }: { items: string[]; className?: string }) {
  return (
    <ul className={cx("space-y-3.5 text-[16.5px]", className)}>
      {items.map((p) => (
        <li key={p} className="flex gap-3">
          <svg viewBox="0 0 20 20" className="mt-[3px] size-[18px] shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 10.4 3.2 3 6.8-7" /></svg>
          <span className="text-ink">{p}</span>
        </li>
      ))}
    </ul>
  );
}

/** Students: study mode, with the essay film. Teachers: you approve every grade. Schools: privacy, then how a school starts. */
function PageSection({ page, c, cm }: { page: EduPageId; c: Copy; cm: Copy }) {
  if (page === "students") {
    return (
      <Section tone="paper" id="integrity">
        <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-14">
          <Reveal className="lg:sticky lg:top-24">
            <p className="eyebrow mb-3">{cm("integrityEyebrow")}</p>
            <h2 className="display-2">{c("integrity.title")}</h2>
            <p className="body-lg mt-5 text-muted">{c("integrity.body")}</p>
            <CheckList items={c.raw<string[]>("integrity.points")} className="mt-7" />
          </Reveal>
          <Reveal index={1}><EduDemo id="edu.integrity" /></Reveal>
        </div>
      </Section>
    );
  }
  if (page === "teachers") {
    return (
      <Section tone="paper" id="integrity">
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)] lg:gap-20">
          <Reveal className="max-w-[580px]">
            <p className="eyebrow mb-3">{cm("controlEyebrow")}</p>
            <h2 className="display-2">{c("control.title")}</h2>
            <p className="body-lg mt-5 text-muted">{c("control.body")}</p>
          </Reveal>
          <Reveal index={1}>
            <div className="rounded-[28px] bg-mist p-7 ring-1 ring-line sm:p-9">
              <p className="text-[17px] font-semibold tracking-[-0.012em] text-ink">{c("control.listTitle")}</p>
              <CheckList items={c.raw<string[]>("control.points")} className="mt-5" />
            </div>
          </Reveal>
        </div>
      </Section>
    );
  }
  if (page === "schools") {
    const posture = c.raw<Array<{ title: string; body: string }>>("privacy.items");
    const steps = c.raw<Array<{ title: string; body: string }>>("rollout.steps");
    const glyphs: EduGlyph[] = ["data", "policy", "lms", "export", "roster", "sso"];
    return (
      <>
        <Section tone="paper" id="privacy">
          <Reveal className="mx-auto max-w-[820px] text-center">
            <p className="eyebrow mb-3">{cm("privacyEyebrow")}</p>
            <h2 className="display-2">{c("privacy.title")}</h2>
            <p className="lead mt-5">{c("privacy.lead")}</p>
          </Reveal>
          <ul className="mt-12 grid gap-x-10 gap-y-9 sm:grid-cols-2 lg:mt-16 lg:grid-cols-3">
            {posture.map((p, i) => (
              <Reveal as="li" key={p.title} index={i % 3} className="flex gap-4">
                <GlyphTile g={glyphs[i % glyphs.length]} size={40} />
                <div><h3 className="font-display text-[19px] font-semibold tracking-[-0.016em] text-ink">{p.title}</h3><p className="mt-1.5 text-[15.5px] leading-relaxed text-muted">{p.body}</p></div>
              </Reveal>
            ))}
          </ul>
          <p className="mx-auto mt-12 max-w-[720px] text-center text-[14.5px] leading-relaxed text-muted">{c("privacy.note")}</p>
        </Section>
        <Section tone="mist" id="rollout">
          <Reveal className="mx-auto max-w-[820px] text-center"><h2 className="display-2">{c("rollout.title")}</h2><p className="lead mt-5">{c("rollout.lead")}</p></Reveal>
          <ol className="mt-12 grid gap-5 md:grid-cols-3 lg:mt-16">
            {steps.map((st, i) => (
              <Reveal as="li" key={st.title} index={i} inner className="rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-8">
                <span className="inline-flex size-9 items-center justify-center rounded-full bg-ink font-display text-[16px] font-semibold text-[var(--ink-fg)]">{i + 1}</span>
                <h3 className="mt-5 font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">{st.title}</h3>
                <p className="mt-2 text-[16px] leading-relaxed text-muted">{st.body}</p>
              </Reveal>
            ))}
          </ol>
        </Section>
      </>
    );
  }
  return null;
}

function Proof({ c, cm }: { c: Copy; cm: Copy }) {
  const items = c.raw<Array<{ stat: string; label: string }>>("proof.items");
  return (
    <Section tone="ink" id="proof">
      <div className="grid gap-12 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-20">
        <Reveal>
          <p className="eyebrow mb-3">{cm("proofEyebrow")}</p>
          <h2 className="display-2">{c("proof.title")}</h2>
          <p className="lead mt-5">{c("proof.lead")}</p>
        </Reveal>
        <ul className="border-t border-line">
          {items.map((it, i) => (
            <Reveal as="li" key={it.label} index={i} className="grid grid-cols-[minmax(96px,auto)_minmax(0,1fr)] items-baseline gap-6 border-b border-line py-6 sm:grid-cols-[150px_minmax(0,1fr)] sm:py-7">
              <span className="font-display text-[clamp(36px,4.4vw,56px)] font-semibold leading-none tracking-[-0.04em] text-ink">{it.stat}</span>
              <span className="text-[16.5px] leading-relaxed text-muted">{it.label}</span>
            </Reveal>
          ))}
        </ul>
      </div>
    </Section>
  );
}

function Examples({ c, cm }: { c: Copy; cm: Copy }) {
  const items = c.raw<Array<{ quote: string; who: string; does: string }>>("examples.items");
  return (
    <Section tone="paper" id="examples">
      <Reveal className="max-w-[760px]">
        <p className="eyebrow mb-3">{cm("examplesEyebrow")}</p>
        <h2 className="display-2">{c("examples.title")}</h2>
      </Reveal>
      <ul className="mt-10 grid gap-5 md:grid-cols-3 lg:mt-14">
        {items.map((x, i) => (
          <Reveal as="li" key={x.quote} index={i} inner className="flex flex-col rounded-[28px] bg-mist p-7 sm:p-8">
            <div className="flex-1">
              <p className="font-display text-[20px] font-semibold leading-snug tracking-[-0.018em] text-ink">{cm("quote", { text: x.quote })}</p>
              <p className="mt-4 text-[14.5px] font-medium text-muted">{x.who}</p>
            </div>
            <p className="mt-6 border-t border-line pt-5 text-[15.5px] leading-relaxed text-ink"><span className="font-semibold">{cm("whatTutiDoes")} </span>{x.does}</p>
          </Reveal>
        ))}
      </ul>
    </Section>
  );
}

function FaqBlock({ s, c, cm, tr }: { s: EduStruct; c: Copy; cm: Copy; tr: Translator }) {
  const items = s.faqs.map((ref) => tr.raw<{ q: string; a: string }>(`eduSite.faqs.${ref}`));
  return (
    <Section tone="mist" id="faq">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)] lg:gap-16">
        <Reveal className="lg:sticky lg:top-24 lg:self-start">
          <h2 className="display-2">{cm("faqTitle")}</h2>
          <p className="lead mt-5">{c("faqLead")}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <PillLink href="/docs" variant="secondary" chevron>{cm("docs")}</PillLink>
          </div>
        </Reveal>
        <Faq items={items} />
      </div>
    </Section>
  );
}

function FinalCta({ s, c, cm, tr }: { s: EduStruct; c: Copy; cm: Copy; tr: Translator }) {
  const school = s.page === "schools";
  return (
    <Section tone="paper" tight id={school ? "contact" : "get-started"}>
      <Reveal>
        <div data-theme="dark" className="relative overflow-hidden rounded-[40px] bg-mist px-6 py-14 text-ink sm:px-12 sm:py-16 lg:px-16 lg:py-20">
          <div className="relative z-10 max-w-[620px]">
            <h2 className="display-2">{c("cta.title")}</h2>
            <p className="lead mt-5">{c("cta.lead")}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              {school
                ? <PillLink href={s.hero.primary} size="lg">{cm("contact")}</PillLink>
                : <>
                    <PillLink href={s.hero.primary} size="lg">{cm("getTuti")}</PillLink>
                    <PillLink href="/downloads" variant="secondary" size="lg" chevron>{cm("download")}</PillLink>
                  </>}
            </div>
          </div>
          <div data-cta-mascot className="pointer-events-none absolute -bottom-3 end-4 hidden size-[200px] sm:block lg:end-14 lg:size-[250px]">
            <Mascot pose={s.page === "teachers" ? "approve" : s.page === "schools" ? "shield" : "celebrate"} size={250} className="size-full object-contain" sizes="250px" />
          </div>
        </div>
      </Reveal>
      <nav aria-label={cm("othersLabel")} className={cx("mt-12 grid gap-3", s.cross.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        {s.cross.map((p) => (
          <Link key={p} href={eduPath(p)} className="card-lift flex items-center justify-between gap-3 rounded-[22px] bg-mist px-5 py-4 text-[15.5px] text-ink">
            <span><span className="block font-semibold">{tr(`eduSite.${p}.short`)}</span><span className="mt-0.5 block text-[14px] text-muted">{tr(`eduSite.${p}.shortLine`)}</span></span>
            <Chevron className="shrink-0 text-muted" />
          </Link>
        ))}
      </nav>
    </Section>
  );
}

export async function EduLanding({ page }: { page: EduPageId }) {
  const tr = await getT();
  const c = tr.sub(`eduSite.${page}`);
  const cm = tr.sub("eduSite.common");
  const s = EDU_STRUCT[page];
  const locale = await getLocale();
  const blocks: ReactNode[] = [
    page === "hub" ? null : <JsonLd key="ld" data={breadcrumbLd(locale, [["Vixi AI", "/"], [tr("nav.features.education.label"), "/education"], [tr(`audiences.${page}.label`), eduPath(page)]])} />,
    <Hero key="hero" s={s} c={c} cm={cm} tr={tr} />,
    page === "hub" ? <Entry key="entry" c={c} /> : null,
    <WatchRun key="run" s={s} c={c} cm={cm} />,
    <Tools key="tools" s={s} c={c} cm={cm} />,
    <Features key="features" s={s} c={c} />,
    <PageSection key="page" page={page} c={c} cm={cm} />,
    <Proof key="proof" c={c} cm={cm} />,
    page === "schools" ? null : <Examples key="examples" c={c} cm={cm} />,
    <FaqBlock key="faq" s={s} c={c} cm={cm} tr={tr} />,
    <FinalCta key="cta" s={s} c={c} cm={cm} tr={tr} />,
  ];
  return <>{blocks}</>;
}
