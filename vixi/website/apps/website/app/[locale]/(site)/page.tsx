import type { Metadata } from "next";
import { pageMetadata } from "@/lib/i18n/metadata";
import { paramLocale } from "@/lib/i18n/params";
import { getTranslator } from "@/lib/i18n/translate";
import { Hero } from "@/components/landing/hero";
import { WhileYou } from "@/components/landing/while-you";
import { Capabilities } from "@/components/landing/capabilities";
import { Together } from "@/components/landing/together";
import { DemosSection } from "@/components/landing/demos";
import { Developers } from "@/components/landing/developers";
import { OpenSource } from "@/components/docs/open-source";
import { Memory } from "@/components/landing/memory";
import { Security } from "@/components/landing/security";
import { Enterprise } from "@/components/landing/enterprise";
import { UseCases } from "@/components/landing/use-cases";
import { PricingFaq } from "@/components/landing/pricing-faq";
import { FinalCta } from "@/components/landing/final-cta";
import { DemoMessages } from "@/components/i18n/demo-messages";
import { JsonLd, organizationLd, softwareApplicationLd, websiteLd } from "@/components/seo/json-ld";
import { getLocale } from "@/lib/i18n/server";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const locale = await paramLocale(params);
  const t = await getTranslator(locale);
  return pageMetadata({
    locale, path: "/", absoluteTitle: t("home.meta.title"), description: t("brand.oneLiner"),
    // app/[locale]/opengraph-image.tsx (served under the locale prefix, /en included)
    image: { url: `/${locale}/opengraph-image`, width: 1200, height: 630, alt: t("brand.tagline") },
  });
}

/**
 * The Vixi AI landing page: thirteen sections, one claim and one proof each (docs/brand/DESIGN-REVIEW.md #6).
 * Hero · Life keeps going (#features) · Everything Vixi can do (#capabilities, links into the docs) · Together (#integrations: devices, platforms, apps) · Demos (#demos, incl. Ideas)
 * · For builders · Open source (#open-source) · Memory (#memory) · Security (#security) · Enterprise (#enterprise) · Use cases · Pricing + FAQ · Final CTA.
 */
export default async function Landing() {
  const locale = await getLocale();
  const t = await getTranslator(locale);
  const description = t("brand.oneLiner");
  return (
    <DemoMessages>
      <JsonLd data={[organizationLd(), websiteLd(locale, description), softwareApplicationLd(locale, description)]} />
      <Hero />
      <WhileYou />
      <Capabilities />
      <Together />
      <DemosSection />
      <Developers />
      <OpenSource />
      <Memory />
      <Security />
      <Enterprise />
      <UseCases />
      <PricingFaq />
      <FinalCta />
    </DemoMessages>
  );
}
