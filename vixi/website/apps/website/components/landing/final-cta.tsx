import { Mascot } from "@vixi/ui/components/brand/mascot";
import { PillLink, PrismGlow, Reveal, Section } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";
import { publicFile } from "./bits";
import { InViewVideo } from "./client";

const V = "brand/video/vixi-wave";

/**
 * Close warm: Vixi waving, one line, two buttons.
 * Light mode plays the wave loop (alpha WebM, or the white-background MP4 multiplied into the page on Safari);
 * dark mode keeps the transparent still, since the MP4's white background can't blend into black.
 */
export async function FinalCta() {
  const t = await getT("landing.finalCta");
  const hasVideo = publicFile(`${V}.mp4`);
  const hasAlpha = publicFile(`${V}-alpha.webm`);
  const poster = publicFile(`${V}-poster.webp`) ? `/${V}-poster.webp?v=3` : undefined;
  return (
    <Section aria-labelledby="cta-title" className="overflow-hidden">
      {/* Tells the footer to skip its peeking Vixi: one mascot at the bottom of the page is enough. */}
      <span hidden data-cta-mascot="" />
      <Reveal inner className="relative flex flex-col items-center text-center">
        <PrismGlow className="left-1/2 top-0 -translate-x-1/2" size={340} blur={100} style={{ opacity: "calc(var(--glow-opacity) * .35)" }} />
        <div className="relative size-[220px] sm:size-[300px]">
          {hasVideo ? (
            <>
              <InViewVideo loop poster={poster} className="lp-light-only size-full object-contain mix-blend-multiply" aria-label={t("videoLabel")}>
                {hasAlpha && <source src={`/${V}-alpha.webm?v=3`} type="video/webm" />}
                <source src={`/${V}.mp4?v=3`} type="video/mp4" />
              </InViewVideo>
              <Mascot pose="wave" size={240} float sizes="240px" className="lp-dark-only size-full p-[20%]" />
            </>
          ) : (
            <Mascot pose="wave" size={240} float sizes="240px" className="size-full p-[12%]" />
          )}
        </div>
        <h2 id="cta-title" className="display-1 relative mt-0">{t("title")}</h2>
        <div className="relative mt-8 flex flex-wrap justify-center gap-3">
          <PillLink href="https://app.tavix.dev/sign-up" size="lg">{t("getTuti")}</PillLink>
          <PillLink href="/downloads" size="lg" variant="secondary">{t("download")}</PillLink>
        </div>
      </Reveal>
    </Section>
  );
}
