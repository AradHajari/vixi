import Link from "@vixi/ui/components/i18n/link";
import { LearnMore, Reveal, Section } from "@/components/marketing";
import { Badge } from "@/components/pages/badge";
import { cx } from "@vixi/ui/lib/cx";
import { getT } from "@/lib/i18n/server";
import { workSignupHref, type WorkTier } from "@/lib/work";

/** The order of `pricing.work.plans`: Team, Business, then Enterprise (no self-serve price). */
const TIERS: readonly WorkTier[] = ["team", "business"];

type Rule = { title: string; body: string };
type AddOn = { name: string; price: string; note: string };
type Plan = { name: string; price?: string; monthly?: string; for: string; includes: string[] };

function Check() {
  return (
    <svg viewBox="0 0 20 20" className="mt-[1px] size-[18px] shrink-0 text-iris" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 10.4 3.2 3 6.8-7" /></svg>
  );
}

/**
 * /pricing#teams: the Vixi AI for Work plans (Team, Business, Enterprise) and free viewer seats, in USD.
 * Copy lives in messages pricing.work.plans: Team $17 yearly / $20 monthly (Claude Sonnet 5.5 by default, $8 pooled
 * credits per paid seat), Business $42 / $50 (Claude Sonnet 5.5 by default, $25 pooled credits per paid seat).
 */
export async function WorkPlans() {
  const t = await getT("pricing.work");
  const tTeams = await getT("teams");
  const plans = t.raw<Plan[]>("plans");
  const viewers = t.raw<string[]>("viewers.includes");
  const addons = t.raw<AddOn[]>("addons.rows");
  const rules = t.raw<Rule[]>("rules.items");
  return (
    <Section id="work" aria-labelledby="teams-title" className="border-t border-line">
      {/* #teams stays a working anchor for old links */}
      <span id="teams" aria-hidden className="absolute -mt-24" />
      <Reveal className="mx-auto flex max-w-[760px] flex-col items-center text-center">
        <p className="flex items-center gap-2.5 text-[14px] font-medium text-muted">{t("eyebrow")}<Badge tone="soon">{tTeams("badge")}</Badge></p>
        <h2 id="teams-title" className="display-2 mt-3">{t("title")}</h2>
        <p className="lead mt-5 max-w-[640px]">{t("lead")}</p>
      </Reveal>
      <ul className="mt-12 grid gap-4 md:grid-cols-2 lg:mt-16 xl:grid-cols-4 lg:gap-5">
        <Reveal as="li" inner className="flex flex-col rounded-[32px] bg-mist p-8 sm:p-9">
          <section aria-label={t("viewers.name")} className="flex flex-1 flex-col">
            <h3 className="font-display text-[24px] font-semibold tracking-[-0.022em] text-ink">{t("viewers.name")}</h3>
            <p className="mt-2 min-h-[44px] text-[15px] leading-snug text-muted">{t("viewers.body")}</p>
            <div className="mt-7 min-h-[92px]">
              <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-display text-[52px] font-semibold leading-none tracking-[-0.045em] text-ink tabular-nums">{t("viewers.price")}</span>
                <span className="text-[14px] text-muted">{t("perSeat")}</span>
              </p>
              <p className="mt-2.5 text-[13.5px] text-muted">{t("viewers.caption")}</p>
            </div>
            <div className="mt-8 border-t border-line pt-7">
              <ul className="space-y-3 text-[15px]">
                {viewers.map((it) => (<li key={it} className="flex gap-3"><Check /><span className="text-ink">{it}</span></li>))}
              </ul>
            </div>
          </section>
        </Reveal>
        {plans.map((p, i) => (
          <Reveal as="li" key={p.name} index={i} inner className={cx("flex flex-col rounded-[32px] bg-paper p-8 sm:p-9", i === 1 ? "shadow-[var(--shadow)] ring-1 ring-ink/15" : "ring-1 ring-line")}>
            <section aria-label={p.name} className="flex flex-1 flex-col">
              <h3 className="font-display text-[24px] font-semibold tracking-[-0.022em] text-ink">{p.name}</h3>
              <p className="mt-2 min-h-[44px] text-[15px] leading-snug text-muted">{p.for}</p>
              <div className="mt-7 min-h-[92px]">
                {p.price ? (
                  <>
                    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <span className="font-display text-[52px] font-semibold leading-none tracking-[-0.045em] text-ink tabular-nums">{p.price}</span>
                      <span className="text-[14px] text-muted">{t("perSeat")}</span>
                    </p>
                    <p className="mt-2.5 text-[13.5px] text-muted">{t("billedYearly")} · {t("billing", { monthly: p.monthly ?? "" })}</p>
                  </>
                ) : (
                  <p className="font-display text-[52px] font-semibold leading-none tracking-[-0.045em] text-ink">{t("custom")}</p>
                )}
              </div>
              {/* Team and Business start a pilot with that plan; Enterprise is set up with our team. */}
              {p.price ? (
                <Link href={workSignupHref(TIERS[i] ?? "team")} data-testid={`work-plan-cta-${TIERS[i] ?? "team"}`} className={cx("btn-pill mt-7 w-full", i === 1 ? "btn-pill-primary" : "btn-pill-secondary")}>{t("pilot")}</Link>
              ) : (
                <Link href="/enterprise" data-testid="work-plan-cta-enterprise" className={cx("btn-pill mt-7 w-full", i === 1 ? "btn-pill-primary" : "btn-pill-secondary")}>{t("talk")}</Link>
              )}
              <div className="mt-8 border-t border-line pt-7">
                {i > 0 && <p className="mb-3.5 text-[14px] font-medium text-ink">{t("everythingIn", { plan: plans[i - 1].name })}</p>}
                <ul className="space-y-3 text-[15px]">
                  {p.includes.map((it) => (
                    <li key={it} className="flex gap-3"><Check /><span className="text-ink">{it}</span></li>
                  ))}
                </ul>
              </div>
            </section>
          </Reveal>
        ))}
      </ul>
      <Reveal className="mt-14">
        <h3 className="font-display text-[24px] font-semibold tracking-[-0.022em] text-ink">{t("addons.title")}</h3>
        <div className="mt-5 overflow-hidden rounded-[24px] ring-1 ring-line">
          <table className="w-full text-start text-[15px]">
            <thead className="bg-mist text-[13px] text-muted">
              <tr><th scope="col" className="px-5 py-3 text-start font-medium sm:px-7">{t("addons.name")}</th><th scope="col" className="px-5 py-3 text-start font-medium sm:px-7">{t("addons.price")}</th><th scope="col" className="hidden px-7 py-3 text-start font-medium md:table-cell" /></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {addons.map((a) => (
                <tr key={a.name} className="align-top">
                  <th scope="row" className="px-5 py-4 text-start font-medium text-ink sm:px-7">
                    {a.name}
                    <span className="mt-1 block text-[14px] font-normal text-muted md:hidden">{a.note}</span>
                  </th>
                  <td className="whitespace-nowrap px-5 py-4 tabular-nums text-ink sm:px-7">{a.price}</td>
                  <td className="hidden px-7 py-4 text-muted md:table-cell">{a.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Reveal>
      <Reveal className="mt-14">
        <h3 className="font-display text-[24px] font-semibold tracking-[-0.022em] text-ink">{t("rules.title")}</h3>
        <dl className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {rules.map((r) => (
            <div key={r.title} className="rounded-[24px] bg-mist p-6">
              <dt className="text-[16px] font-semibold text-ink">{r.title}</dt>
              <dd className="mt-1.5 text-[15px] leading-relaxed text-muted">{r.body}</dd>
            </div>
          ))}
        </dl>
      </Reveal>
      <p className="mx-auto mt-8 max-w-[720px] text-balance text-center text-[14.5px] leading-relaxed text-muted">{t("fine")} {t("early")}</p>
      <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
        <Link href="/enterprise" data-testid="work-cta-sales" className="btn-pill btn-pill-primary">{t("talkSales")}</Link>
        <Link href="/enterprise" data-testid="work-cta-pilot" className="btn-pill btn-pill-secondary">{t("pilotAll")}</Link>
      </div>
      <p className="mt-6 text-center"><LearnMore href="/enterprise">{t("more")}</LearnMore></p>
    </Section>
  );
}
