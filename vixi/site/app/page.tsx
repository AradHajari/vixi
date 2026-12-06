import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Hero } from "@/components/home/hero";
import { Features } from "@/components/home/features";
import { Capabilities } from "@/components/home/capabilities";
import { Devices } from "@/components/home/devices";
import { Demos } from "@/components/home/demos";
import { Coding } from "@/components/home/coding";
import { OpenSource } from "@/components/home/open-source";
import { Memory } from "@/components/home/memory";
import { Security } from "@/components/home/security";
import { Cloud } from "@/components/home/cloud";
import { UseCases } from "@/components/home/use-cases";
import { PricingFaq } from "@/components/home/pricing-faq";
import { FinalCta } from "@/components/home/final-cta";
import { JsonLd, organizationLd, softwareLd, websiteLd } from "@/components/site/json-ld";
import { pageMetadata } from "@/lib/metadata";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  return pageMetadata({ path: "/", title: `Vixi AI · ${t("brand.tagline")}`, absoluteTitle: true, description: t("brand.oneLiner") });
}

/**
 * The landing page, in the original Vixi order: hero · what Vixi does (#features) · everything it can do
 * (#capabilities) · devices and apps (#integrations) · watch Vixi work (#demos) · coding · open source and
 * self-host (#open-source) · memory (#memory) · approvals and security (#security) · Vixi Cloud (#cloud) ·
 * use cases · pricing and questions · closing call to action.
 */
export default async function Home() {
  const t = await getTranslations("common");
  return (
    <>
      <JsonLd data={[organizationLd(), websiteLd(t("brand.oneLiner")), softwareLd(t("brand.oneLiner"))]} />
      <Hero />
      <Features />
      <Capabilities />
      <Devices />
      <Demos />
      <Coding />
      <OpenSource />
      <Memory />
      <Security />
      <Cloud />
      <UseCases />
      <PricingFaq />
      <FinalCta />
    </>
  );
}
