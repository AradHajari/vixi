import Link from "@vixi/ui/components/i18n/link";
import { PillLink, Reveal, Section, SectionHeading } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";
import { Icon, type IconName } from "./bits";

/** Each pillar links to its Enterprise page. */
const PILLAR_HREF = ["/enterprise#ask", "/enterprise#delegate", "/enterprise#safe", "/enterprise#control"];

/**
 * Vixi AI for Work, on the home page: "Vixi for your whole company" (copy: landing.enterprise). Four pillars, one compact
 * picture (a cited answer with a source you can't see, and a teammate waiting for approval), and the way into /enterprise.
 */
export async function Enterprise() {
  const t = await getT("landing.enterprise");
  const pillars = t.raw<Array<{ icon: IconName; title: string; body: string }>>("pillars");
  const cites = t.raw<string[]>("card.cites");
  return (
    <Section id="enterprise" tone="mist" aria-label={t("label")}>
      <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] lg:gap-16">
        <div>
          <Reveal>
            <SectionHeading align="left" eyebrow={t("eyebrow")} title={t("title")} lead={t("lead")} />
          </Reveal>
          <ul className="mt-10 grid gap-x-8 gap-y-7 sm:grid-cols-2">
            {pillars.map((p, i) => (
              <Reveal as="li" key={p.title} index={i} className="icon-host flex gap-3.5">
                <Icon name={p.icon} className="icon-glyph mt-[2px] size-6 shrink-0 text-ink/70" />
                <div className="min-w-0">
                  <h3 className="text-[17px] font-semibold tracking-[-0.012em] text-ink"><Link href={PILLAR_HREF[i] ?? "/enterprise"} className="hover:underline">{p.title}</Link></h3>
                  <p className="mt-1 text-[15px] leading-snug text-muted">{p.body}</p>
                </div>
              </Reveal>
            ))}
          </ul>
          <Reveal className="mt-10 flex flex-wrap gap-3">
            <PillLink href="/enterprise" size="lg" chevron>{t("cta")}</PillLink>
            <PillLink href="/pricing#work" variant="secondary" size="lg">{t("cta2")}</PillLink>
          </Reveal>
        </div>

        <Reveal inner className="lp-card p-5 sm:p-6">
          <div aria-hidden inert className="space-y-4">
            <p className="text-[13px] font-medium text-muted">{t("card.title")}</p>
            <p className="ms-auto w-fit max-w-[88%] rounded-[20px] rounded-ee-[6px] bg-ink px-4 py-2.5 text-[15px] leading-[21px] text-paper">{t("card.q")}</p>
            <div className="max-w-[94%] space-y-2.5 rounded-[20px] rounded-es-[6px] bg-mist px-4 py-3 text-[15px] leading-[21px] text-ink">
              <p>{t("card.a")}</p>
              <p className="flex flex-wrap gap-1.5">
                {cites.map((c) => <span key={c} className="rounded-full bg-paper px-2.5 py-1 text-[12.5px] text-muted ring-1 ring-line">{c}</span>)}
              </p>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted">
                <Icon name="lock" className="size-3.5" />{t("card.restricted")} · <span className="font-medium text-ink">{t("card.request")}</span>
              </p>
            </div>
            <div className="rounded-[20px] p-4 ring-1 ring-line">
              <p className="text-[12.5px] text-muted">{t("card.teammate")}</p>
              <p className="mt-0.5 text-[15px] font-semibold text-ink">{t("card.proposal")}</p>
              <div className="mt-3 flex gap-2">
                <span className="btn-pill btn-pill-primary btn-pill-sm">{t("card.approve")}</span>
                <span className="btn-pill btn-pill-secondary btn-pill-sm">{t("card.deny")}</span>
              </div>
            </div>
          </div>
        </Reveal>
      </div>
    </Section>
  );
}
