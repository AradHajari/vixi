import type { Metadata } from "next";
import { Mascot } from "@vixi/ui/components/brand/mascot";
import { PillLink, PrismGlow, Reveal, Section, SectionHeading } from "@/components/marketing";
import { Badge, type BadgeTone } from "@/components/pages/badge";
import { ScrollStrip } from "@/components/pages/scroll-strip";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import { SALES_EMAIL, SECURITY_EMAIL, mailto } from "@/lib/work";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "trust.meta");
  return pageMetadata({ locale, path: "/trust", title: t("title"), description: t("description") });
}

/**
 * Status of each row, by index into the copy lists. ACCURACY RULE: a row is "inUse"/"included"/"available" only when
 * it is true today; anything not live is "planned" (no dates) or "pending". Change these together with the copy.
 */
type Status = "included" | "inUse" | "pending" | "planned" | "optional" | "onRequest" | "draft" | "available";
const TONE: Record<Status, BadgeTone> = {
  included: "live", inUse: "live", available: "live", pending: "pending", optional: "preview", onRequest: "preview", draft: "preview", planned: "soon",
};
/** trust.where.subprocessors.rows: Hetzner, AWS Bedrock, Cloudflare, Stripe (billing not open), Resend, Expo (push). */
const SUBPROCESSORS: Status[] = ["inUse", "inUse", "inUse", "pending", "pending", "pending"];
/** trust.where.integrations.rows: Recall.ai (no account yet), Slack, Microsoft, Google. */
const INTEGRATIONS: Status[] = ["pending", "optional", "optional", "optional"];
/** trust.roadmap.items: subprocessor list, DPA, AI policy, SOC 2 I, SOC 2 II, ISO 27001, pen test, BYOK, region, HIPAA. */
const ROADMAP: Status[] = ["available", "draft", "draft", "planned", "planned", "planned", "planned", "planned", "planned", "planned"];

type Point = { title: string; body: string };
type Row = { vendor: string; purpose: string; location?: string };

export default async function Trust() {
  const t = await getT("trust");
  const status = (s: Status) => <Badge tone={TONE[s]}>{t(`status.${s}`)}</Badge>;
  const packHref = mailto(SALES_EMAIL, t("docs.mailSubject"));
  const groups = t.raw<Array<{ title: string; items: Point[] }>>("protect.groups");
  const subs = t.raw<Row[]>("where.subprocessors.rows");
  const ints = t.raw<Row[]>("where.integrations.rows");
  const cols = (k: string) => t(`where.subprocessors.cols.${k}`);
  // Stacked rows on phones: each cell shows its column name (data-label) instead of a header row.
  const cell = "block py-1 sm:table-cell sm:py-4 sm:pe-6 sm:align-top max-sm:before:me-2 max-sm:before:font-medium max-sm:before:text-ink max-sm:before:content-[attr(data-label)':']";

  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden bg-paper">
        <div className="container-wide grid items-center gap-6 pb-14 pt-14 sm:pt-20 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)] lg:pb-20 lg:pt-28">
          <div className="animate-rise">
            <p className="mb-4 flex flex-wrap items-center gap-2.5">
              <span className="eyebrow">{t("hero.eyebrow")}</span>
              <Badge tone="soon">{t("badge")}</Badge>
            </p>
            <h1 className="display-1 max-w-[16ch] lg:!text-[clamp(56px,5.4vw,80px)]">{t("hero.title")}</h1>
            <p className="lead mt-6 max-w-[640px]">{t("hero.lead")}</p>
            <div className="mt-9 flex flex-wrap gap-3">
              <a href={packHref} className="btn-pill btn-pill-primary btn-pill-lg" data-trust-pack>{t("hero.pack")}</a>
              <PillLink href="#report" variant="secondary" size="lg" chevron>{t("hero.report")}</PillLink>
            </div>
          </div>
          <div className="relative mx-auto hidden size-[260px] items-center justify-center sm:flex lg:size-[300px]">
            <PrismGlow size="78%" className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" />
            <Mascot pose="shield" size={320} priority float className="relative h-auto w-full" sizes="300px" />
          </div>
        </div>
      </section>

      {/* How we protect company data */}
      <Section tone="mist" id="protect">
        <Reveal><SectionHeading align="left" title={t("protect.title")} lead={t("protect.lead")} /></Reveal>
        <div className="mt-12 lg:mt-16">
          {groups.map((g, gi) => (
            <Reveal key={g.title} index={gi % 3} className="grid gap-6 border-t border-line py-10 first:border-t-0 first:pt-0 lg:grid-cols-[minmax(0,260px)_minmax(0,1fr)] lg:gap-12 lg:py-12">
              <h3 className="font-display text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink">{g.title}</h3>
              <dl className="grid gap-x-10 gap-y-7 md:grid-cols-2">
                {g.items.map((it) => (
                  <div key={it.title}>
                    <dt className="flex flex-wrap items-center gap-2 text-[17px] font-semibold tracking-[-0.012em] text-ink">{it.title}</dt>
                    <dd className="mt-1.5 text-[15.5px] leading-relaxed text-muted">{it.body}</dd>
                  </div>
                ))}
              </dl>
            </Reveal>
          ))}
        </div>
      </Section>

      {/* Where data lives */}
      <Section id="where">
        <Reveal><SectionHeading align="left" title={t("where.title")} lead={t("where.lead")} /></Reveal>
        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:mt-16">
          {(["hosting", "models"] as const).map((k, i) => (
            <Reveal key={k} index={i} inner className="rounded-[28px] bg-mist p-7 ring-1 ring-line sm:p-8">
              <p className="eyebrow">{t(`where.${k}.label`)}</p>
              <p className="mt-3 font-display text-[24px] font-semibold leading-tight tracking-[-0.02em] text-ink">{t(`where.${k}.value`)}</p>
              <p className="mt-2 text-[16px] leading-relaxed text-muted">{t(`where.${k}.body`)}</p>
            </Reveal>
          ))}
        </div>

        <Reveal className="mt-16 lg:mt-20" id="subprocessors">
          <h3 className="display-3">{t("where.subprocessors.title")}</h3>
          <p className="mt-2 text-[16px] leading-relaxed text-muted">{t("where.subprocessors.lead")}</p>
          <ScrollStrip snap={false} center={false} className="mt-6 -mx-1 px-1 sm:overflow-x-auto"><table className="block w-full text-start text-[15.5px] leading-relaxed sm:table">
            <thead className="max-sm:sr-only">
              <tr className="border-b border-line text-[13px] font-medium uppercase tracking-[0.06em] text-muted">
                {(["vendor", "purpose", "location", "status"] as const).map((c) => <th key={c} scope="col" className="pb-3 pe-6 text-start font-medium">{cols(c)}</th>)}
              </tr>
            </thead>
            <tbody className="block sm:table-row-group">
              {subs.map((r, i) => (
                <tr key={r.vendor} className="block border-b border-line py-4 sm:table-row sm:py-0">
                  <th scope="row" className="block pb-1 text-start font-semibold text-ink sm:table-cell sm:py-4 sm:pe-6 sm:align-top">{r.vendor}</th>
                  <td className={`${cell} text-muted max-sm:before:hidden`}>{r.purpose}</td>
                  <td data-label={cols("location")} className={`${cell} whitespace-nowrap text-ink`}>{r.location}</td>
                  <td className="block pt-2 sm:table-cell sm:py-4 sm:align-top">{status(SUBPROCESSORS[i] ?? "planned")}</td>
                </tr>
              ))}
            </tbody>
          </table></ScrollStrip>
          <p className="mt-4 text-[14px] text-muted">{t("where.subprocessors.note")}</p>
        </Reveal>

        <Reveal className="mt-16" id="integrations">
          <h3 className="display-3">{t("where.integrations.title")}</h3>
          <p className="mt-2 max-w-[760px] text-[16px] leading-relaxed text-muted">{t("where.integrations.lead")}</p>
          <ul className="mt-6 grid gap-3 sm:grid-cols-2">
            {ints.map((r, i) => (
              <li key={r.vendor} className="flex flex-col gap-2 rounded-[22px] bg-paper p-5 ring-1 ring-line sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[17px] font-semibold tracking-[-0.012em] text-ink">{r.vendor}</span>
                  {status(INTEGRATIONS[i] ?? "optional")}
                </div>
                <p className="text-[15.5px] leading-relaxed text-muted">{r.purpose}</p>
              </li>
            ))}
          </ul>
        </Reveal>
      </Section>

      {/* Compliance roadmap */}
      <Section tone="mist" id="roadmap">
        <Reveal><SectionHeading align="left" title={t("roadmap.title")} lead={t("roadmap.lead")} /></Reveal>
        <ul className="mt-12 grid gap-3 sm:grid-cols-2 lg:mt-16 lg:grid-cols-3">
          {t.raw<Point[]>("roadmap.items").map((it, i) => (
            <Reveal as="li" key={it.title} index={i % 3} inner className="flex flex-col rounded-[24px] bg-paper p-6 ring-1 ring-line">
              <span className="self-start">{status(ROADMAP[i] ?? "planned")}</span>
              <h3 className="mt-4 text-[17px] font-semibold tracking-[-0.012em] text-ink">{it.title}</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{it.body}</p>
            </Reveal>
          ))}
        </ul>
      </Section>

      {/* Documents */}
      <Section id="documents">
        <Reveal><SectionHeading align="left" title={t("docs.title")} lead={t("docs.lead")} /></Reveal>
        <ul className="mt-12 grid gap-3 md:grid-cols-3 lg:mt-14">
          {t.raw<Point[]>("docs.items").map((it, i) => (
            <Reveal as="li" key={it.title} index={i} inner className="flex flex-col rounded-[24px] bg-mist p-6 ring-1 ring-line">
              <span className="self-start">{status("onRequest")}</span>
              <h3 className="mt-4 text-[17px] font-semibold tracking-[-0.012em] text-ink">{it.title}</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{it.body}</p>
            </Reveal>
          ))}
        </ul>
        <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
          <a href={packHref} className="btn-pill btn-pill-primary btn-pill-lg" data-trust-pack>{t("docs.cta")}</a>
          <p className="text-[14px] text-muted">{t("docs.mailNote", { email: SALES_EMAIL })}</p>
        </div>
      </Section>

      {/* Report a vulnerability */}
      <Section tone="mist" id="report">
        <Reveal className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16">
          <div>
            <h2 className="display-2">{t("report.title")}</h2>
            <p className="lead mt-5">{t.rich("report.lead", { link: (c) => <a href={mailto(SECURITY_EMAIL)} className="text-iris underline underline-offset-2" dir="ltr">{c}</a> })}</p>
          </div>
          <div>
            <ul className="space-y-4">
              {t.raw<string[]>("report.items").map((s) => (
                <li key={s} className="flex gap-3 text-[16px] leading-relaxed text-ink">
                  <svg viewBox="0 0 24 24" className="mt-1 size-[18px] shrink-0 text-ink" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5 9.5 17 19 7.5" /></svg>
                  <span>{s}</span>
                </li>
              ))}
            </ul>
            <p className="mt-6 text-[15px] text-muted">{t("report.note")}</p>
          </div>
        </Reveal>
      </Section>

      {/* CTA */}
      <Section tight>
        <Reveal className="flex flex-col items-center text-center">
          <h2 className="display-2 max-w-[820px]">{t("cta.title")}</h2>
          <p className="lead mt-5 max-w-[560px]">{t("cta.lead")}</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <a href={packHref} className="btn-pill btn-pill-primary btn-pill-lg" data-trust-pack>{t("cta.pack")}</a>
            <PillLink href="/enterprise" variant="secondary" size="lg" chevron>{t("cta.teams")}</PillLink>
          </div>
        </Reveal>
      </Section>
    </>
  );
}
