import { getTranslations } from "next-intl/server";
import { Mascot, PrismGlow } from "@/components/brand/mascot";
import { Reveal } from "@/components/marketing/reveal";
import { PillLink, Section } from "@/components/marketing/section";
import { SIGN_UP_URL } from "@/lib/site";

/** "Say hi to Vixi." The waving mascot on a soft glow, then Get Vixi and Download. */
export async function FinalCta() {
  const t = await getTranslations("showcase.finalCta");
  return (
    <Section id="get-vixi" className="overflow-hidden" aria-labelledby="final-cta-title">
      <div className="relative flex flex-col items-center text-center">
        <div className="relative grid size-[220px] place-items-center sm:size-[300px]">
          <PrismGlow size={340} blur={100} className="left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ opacity: "calc(var(--glow-opacity) * .35)" }} />
          <Mascot pose="wave" size={300} float className="relative size-full object-contain" />
        </div>
        <Reveal><h2 id="final-cta-title" className="display-1 mt-6">{t("title")}</h2></Reveal>
        <Reveal className="mt-8 flex flex-wrap justify-center gap-3">
          <PillLink href={SIGN_UP_URL} size="lg">{t("getVixi")}</PillLink>
          <PillLink href="/downloads" variant="secondary" size="lg">{t("download")}</PillLink>
        </Reveal>
      </div>
    </Section>
  );
}
