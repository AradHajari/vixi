/**
 * Education plans on /pricing (#education): Students free, Teachers free to start (personal grading and materials in
 * chat), Schools and Districts through sales. School and District are set up with our team: no self-serve price, and their
 * CTA goes to the contact block on /for/schools (lib/edu.ts SCHOOL_CONTACT_PAGE).
 * It is one self-contained section, inserted into the pricing page with a single line, so other pricing changes
 * merge around it. Copy: pricing.education.
 */
import Link from "@vixi/ui/components/i18n/link";
import { Chevron, Reveal, Section } from "@/components/marketing";
import { toolStyle, type Tool } from "@/components/edu/tool";
import { getT } from "@/lib/i18n/server";
import { cx } from "@vixi/ui/lib/cx";
import { SCHOOL_CONTACT_PAGE } from "@/lib/edu";
import "@/components/edu/edu-site.css";

type Plan = { id: "students" | "teachers" | "school" | "district"; tool: Tool; href: string; featured?: boolean };
// No paid student plan: billing has only free/plus/pro (/v1/config). lib/i18n/brand-guard.test.ts keeps that copy out of the messages.
const PLANS: Plan[] = [
  { id: "students", tool: "cards", href: "https://app.tavix.dev/sign-up" },
  { id: "teachers", tool: "grade", href: "https://app.tavix.dev/sign-up" },
  { id: "school", tool: "notes", href: SCHOOL_CONTACT_PAGE },
  { id: "district", tool: "tutor", href: SCHOOL_CONTACT_PAGE },
];

export async function SchoolPlans() {
  const t = await getT("pricing.education");
  return (
    <Section tone="paper" id="education" aria-labelledby="education-title">
      <Reveal className="mx-auto max-w-[820px] text-center">
        <p className="eyebrow mb-3">{t("eyebrow")}</p>
        <h2 id="education-title" className="display-2">{t("title")}</h2>
        <p className="lead mt-5">{t("lead")}</p>
      </Reveal>
      {(["individual", "schools"] as const).map((group, g) => (
        <div key={group} className={g ? "mt-12" : "mt-12 lg:mt-16"}>
          <h3 className="mb-5 text-[15px] font-semibold text-muted">{t(`groups.${group}`)}</h3>
          <ul className={cx("grid gap-5", "md:grid-cols-2")}>
            {PLANS.filter((p) => (group === "individual") === ["students", "teachers"].includes(p.id)).map((p, i) => (
              <Reveal as="li" key={p.id} index={i} inner style={toolStyle(p.tool)}
                className={cx("relative flex flex-col rounded-[30px] bg-paper p-7 ring-1 sm:p-8", p.featured ? "ring-[color-mix(in_oklab,var(--tone)_40%,var(--line))] shadow-[var(--shadow)]" : "ring-line")}>
                <div className="flex items-center justify-between gap-3">
                  <p className="flex items-center gap-2 font-display text-[20px] font-semibold tracking-[-0.018em] text-ink"><span aria-hidden className="tool-dot size-2.5 rounded-full" />{t(`plans.${p.id}.name`)}</p>
                  {p.featured && <span className="tool-tile rounded-full px-2.5 py-1 text-[12px] font-semibold">{t("schoolEmail")}</span>}
                </div>
                <p className="mt-2 text-[15px] leading-snug text-muted">{t(`plans.${p.id}.line`)}</p>
                <p className="mt-7 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="font-display text-[44px] font-semibold leading-none tracking-[-0.04em] text-ink">{t(`plans.${p.id}.price`)}</span>
                  <span className="text-[14px] text-muted">{t(`plans.${p.id}.unit`)}</span>
                </p>
                <ul className="mt-7 space-y-3 border-t border-line pt-7 text-[15px]">
                  {t.raw<string[]>(`plans.${p.id}.items`).map((it) => (
                    <li key={it} className="flex gap-3">
                      <svg viewBox="0 0 20 20" className="mt-[2px] size-[17px] shrink-0" style={{ color: "var(--tone)" }} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 10.4 3.2 3 6.8-7" /></svg>
                      <span className="text-ink">{it}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-auto pt-8">
                  <Link href={p.href} className={cx("btn-pill w-full", p.featured ? "btn-pill-primary" : "btn-pill-secondary")}>{t(`plans.${p.id}.cta`)}{!p.featured && <Chevron className="ms-0.5" />}</Link>
                </div>
              </Reveal>
            ))}
          </ul>
        </div>
      ))}
      <p className="mx-auto mt-10 max-w-[720px] text-balance text-center text-[14.5px] leading-relaxed text-muted">{t("note")}</p>
    </Section>
  );
}
