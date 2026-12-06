import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PlanCards, type PlanStrings, type PlanView } from "@/components/pricing/plan-cards";
import { Faq } from "@/components/marketing/faq";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, Section, SectionHeading } from "@/components/marketing/section";
import { JsonLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";
import { CURRENCY, PLANS, formatPrice } from "@/lib/plans";
import { SITE_URL } from "@/lib/site";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pricing.meta");
  return pageMetadata({ path: "/pricing", title: t("title"), description: t("description") });
}

type Item = { title: string; body: string };

export default async function PricingPage() {
  const t = await getTranslations("pricing");
  const plans: PlanView[] = PLANS.map((p) => ({
    id: p.id,
    name: t(`plans.${p.id}.name`),
    line: t(`plans.${p.id}.line`),
    chip: t(`plans.${p.id}.chip`),
    cta: t(`plans.${p.id}.cta`),
    note: t(`plans.${p.id}.note`),
    features: t.raw(`plans.${p.id}.features`) as string[],
    href: p.href,
    featured: !!p.featured,
    monthly: p.monthly === null ? null : formatPrice(p.monthly),
    yearly: p.yearly === null ? null : formatPrice(p.yearly),
  }));
  const s: PlanStrings = {
    toggleLabel: t("toggle.label"),
    monthly: t("toggle.monthly"),
    yearly: t("toggle.yearly"),
    yearlyBadge: t("toggle.yearlyBadge"),
    free: t("card.free"),
    forever: t("card.forever"),
    perMonth: t("card.perMonth"),
    perYear: t("card.perYear"),
    // Placeholder kept literal so the client fills in the other period's price.
    orYearly: t("card.orYearly", { price: "{price}" }),
    orMonthly: t("card.orMonthly", { price: "{price}" }),
    popular: t("card.popular"),
  };
  const how = t.raw("how.items") as Item[];
  const included = t.raw("included.items") as Item[];
  const faq = t.raw("faq.items") as Array<{ q: string; a: string }>;

  const productLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Vixi",
    brand: { "@type": "Brand", name: "Vixi AI" },
    url: `${SITE_URL}/pricing`,
    offers: PLANS.map((p) => ({ "@type": "Offer", name: t(`plans.${p.id}.name`), price: (p.monthly ?? 0).toFixed(2), priceCurrency: CURRENCY })),
  };
  const faqLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };

  return (
    <>
      <JsonLd data={[productLd, faqLd]} />
      <Section className="!pb-16 !pt-[clamp(56px,7vw,96px)] sm:!pb-20">
        <SectionHeading size={1} title={t("hero.title")} lead={t("hero.lead")} className="animate-rise" />
        <div className="mt-12">
          <PlanCards plans={plans} s={s} />
        </div>
        <p className="mx-auto mt-8 max-w-[520px] text-balance text-center text-[14px] leading-[1.7] text-muted">{t("underCards")}</p>
      </Section>

      <Section className="border-t border-line" tight>
        <h2 className="display-3 text-[26px]">{t("how.title")}</h2>
        <Reveal inner className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {how.map((it) => (
            <div key={it.title} className="lp-card-mist p-6">
              <h3 className="text-[17px] font-semibold text-ink">{it.title}</h3>
              <p className="mt-2 text-[15px] leading-[1.6] text-muted">{it.body}</p>
            </div>
          ))}
        </Reveal>
      </Section>

      <Section tone="mist">
        <SectionHeading title={t("included.title")} />
        <Reveal inner className="mt-12 grid gap-5 md:grid-cols-3">
          {included.map((it) => (
            <div key={it.title} className="lp-card p-8">
              <h3 className="font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">{it.title}</h3>
              <p className="mt-3 text-[16px] leading-[1.6] text-muted">{it.body}</p>
            </div>
          ))}
        </Reveal>
        <div className="mt-10 text-center">
          <LearnMore href="/security">{t("included.link")}</LearnMore>
        </div>
      </Section>

      <Section>
        <SectionHeading title={t("faq.title")} />
        <Faq className="mt-12" items={faq} />
      </Section>
    </>
  );
}
