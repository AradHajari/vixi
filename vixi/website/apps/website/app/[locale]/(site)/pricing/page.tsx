import { SchoolPlans } from "@/components/pricing/school-plans";
import type { Metadata } from "next";
import { LearnMore, Reveal, Section } from "@/components/marketing";
import { Faq } from "@/components/pages/faq";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getT } from "@/lib/i18n/server";
import { getTranslator } from "@/lib/i18n/translate";
import { WorkPlans } from "./work-plans";
import { PricingPlans } from "./plans";
import { PricingTabs } from "./tabs";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale, "pricing.meta");
  return pageMetadata({ locale, path: "/pricing", title: t("title"), description: t("description") });
}

export default async function Pricing() {
  const t = await getT("pricing");
  const always = t.raw<Array<{ title: string; body: string }>>("always.items");
  const faqs = t.raw<Array<{ q: string; a: string }>>("faq.items");
  return (
    <>
      <section className="bg-paper">
        <div className="container-text flex flex-col items-center pb-14 pt-16 text-center sm:pt-24 lg:pb-16">
          <h1 className="display-1 animate-rise">{t("title")}</h1>
          <p className="lead mt-6 max-w-[560px] animate-rise">{t("lead")}</p>
          <PricingTabs label={t("tabsLabel")} personal={t("personal")} forTeams={t("forTeams")} />
        </div>
      </section>

      <section id="personal" className="scroll-mt-20 bg-paper pb-20 lg:pb-28">
        <div className="container-wide">
          <Reveal><PricingPlans /></Reveal>
          <p className="mx-auto mt-8 max-w-[560px] text-balance text-center text-[14.5px] leading-relaxed text-muted">{t("byok")}</p>
        </div>
      </section>

      <WorkPlans />

      <Section tone="mist" tight>
        <Reveal><h2 className="display-2 text-center">{t("always.title")}</h2></Reveal>
        <div className="mt-12 grid gap-5 md:grid-cols-3">
          {always.map(({ title, body }, i) => (
            <Reveal key={title} index={i} inner className="rounded-[28px] bg-paper p-7 ring-1 ring-line sm:p-8">
              <h3 className="font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">{title}</h3>
              <p className="mt-2 text-[16px] leading-relaxed text-muted">{body}</p>
            </Reveal>
          ))}
        </div>
        <p className="mt-10 text-center"><LearnMore href="/security">{t("always.more")}</LearnMore></p>
      </Section>

      <SchoolPlans />
      <Section container="text">
        <h2 className="display-2 mb-10 text-center sm:mb-14">{t("faq.title")}</h2>
        <Faq items={faqs} />
      </Section>
    </>
  );
}
