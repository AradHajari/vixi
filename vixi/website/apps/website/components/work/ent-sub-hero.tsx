import Link from "@vixi/ui/components/i18n/link";
import { PillLink } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { JsonLd, breadcrumbLd } from "@/components/seo/json-ld";
import { getLocale, getT } from "@/lib/i18n/server";
import { SALES_EMAIL, WORK_PILOT_HREF, mailto } from "@/lib/work";

/** Hero for the Enterprise side pages (security, self-hosting): a back link instead of tabs, a title, a lead and the two buttons. */
export async function EntSubHero({ eyebrow, title, lead, back, crumb, path }: { eyebrow: string; title: string; lead: string; back: string; crumb: string; path: string }) {
  const u = await getT("entpages");
  const t = await getT("teams.ent");
  const w = await getT("teams");
  const locale = await getLocale();
  const trail: Array<readonly [string, string]> = [[u("crumbs.home"), "/"], [u("crumbs.enterprise"), "/enterprise"], [crumb, path]];
  return (
    <section className="relative overflow-hidden bg-paper" aria-labelledby="ent-title">
      <JsonLd data={breadcrumbLd(locale, trail)} />
      <div className="container-wide pt-5">
        <Link href="/enterprise" className="inline-flex min-h-11 items-center gap-1.5 text-[14.5px] font-medium text-muted hover:text-ink">
          <svg aria-hidden viewBox="0 0 24 24" className="size-4 rtl:-scale-x-100" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M15 6l-6 6 6 6" /></svg>{back}
        </Link>
      </div>
      <div className="container-wide flex flex-col items-center pb-10 pt-6 text-center sm:pt-10 lg:pb-14">
        <p className="animate-rise mb-4 flex items-center gap-2.5"><span className="eyebrow">{eyebrow}</span><Badge tone="soon">{w("badge")}</Badge></p>
        <h1 id="ent-title" className="animate-rise max-w-[18ch] font-display text-[clamp(38px,5.6vw,68px)] font-semibold leading-[1.03] tracking-[-0.036em] [text-wrap:balance]">{title}</h1>
        <p className="lead animate-rise mt-4 max-w-[600px]">{lead}</p>
        <div className="animate-rise mt-6 flex flex-wrap justify-center gap-3">
          <a href={mailto(SALES_EMAIL, t("salesSubject"))} className="btn-pill btn-pill-primary btn-pill-lg">{t("hero.sales")}</a>
          <PillLink href={WORK_PILOT_HREF} size="lg" variant="secondary">{t("hero.pilot")}</PillLink>
        </div>
      </div>
    </section>
  );
}
