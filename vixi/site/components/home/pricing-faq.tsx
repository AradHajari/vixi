import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Faq } from "@/components/marketing/faq";
import { Reveal } from "@/components/marketing/reveal";
import { LearnMore, PillLink, Section } from "@/components/marketing/section";
import { SIGN_UP_URL } from "@/lib/site";

type Qa = { q: string; a: string; link: string; href: string };

/** "Start free." (no prices here, the pricing page has them), then six questions. */
export async function PricingFaq() {
  const t = await getTranslations("showcase.pricingFaq");
  const faqs = t.raw("faqs") as Qa[];
  return (
    <>
      <Section id="pricing" tone="mist" className="!pb-0" aria-labelledby="pricing-title">
        <Reveal className="lp-card p-8 sm:p-12 lg:p-14">
          <h2 id="pricing-title" className="display-2">{t("title")}</h2>
          <p className="body-lg mt-4 max-w-[640px] text-muted">{t("lead")}</p>
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-4">
            <PillLink href={SIGN_UP_URL} size="lg">{t("getVixi")}</PillLink>
            <LearnMore href="/pricing">{t("seePricing")}</LearnMore>
          </div>
        </Reveal>
      </Section>
      <Section id="faq" tone="mist" container="text" aria-labelledby="faq-title">
        <Reveal><h2 id="faq-title" className="display-2 text-center">{t("questionsTitle")}</h2></Reveal>
        <Faq
          className="mt-10 sm:mt-12"
          items={faqs.map((f) => ({
            q: f.q,
            a: <>{f.a} <Link href={f.href} className="font-medium text-iris-ink underline-offset-4 hover:underline dark:text-iris">{f.link}</Link></>,
          }))}
        />
      </Section>
    </>
  );
}
