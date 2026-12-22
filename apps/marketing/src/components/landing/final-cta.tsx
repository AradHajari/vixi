import { Mascot } from "../../ui/brand/mascot";
import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { PillLink, PrismGlow, Reveal, Section } from "../marketing";
import { DownloadButton } from "./download-button";

const VIDEO = "/brand/video/vixi-wave";

/**
 * Light pages play the wave: a transparent WebM, or on Safari an MP4 whose white background
 * multiplies into the page. White cannot blend into black, so dark pages show the still.
 */
function FinalCtaSection() {
  const t = useT("landing.finalCta");
  const media = useT("common.media");
  return (
    <Section aria-labelledby="cta-title" className="overflow-hidden">
      <Reveal inner className="relative flex flex-col items-center text-center">
        <PrismGlow
          className="left-1/2 top-0 -translate-x-1/2"
          size={340}
          blur={100}
          style={{ opacity: "calc(var(--glow-opacity) * .35)" }}
        />
        <div className="relative size-[220px] sm:size-[300px]">
          <video
            muted
            playsInline
            loop
            preload="none"
            data-in-view
            data-poster={`${VIDEO}-poster.webp`}
            aria-label={t("videoLabel")}
            className="lp-light-only size-full object-contain mix-blend-multiply"
          >
            <source src={`${VIDEO}-alpha.webm`} type="video/webm" />
            <source src={`${VIDEO}.mp4`} type="video/mp4" />
          </video>
          <button
            type="button"
            data-video-toggle
            data-pause-label={media("pause")}
            data-play-label={media("play")}
            aria-label={media("pause")}
            className="video-toggle lp-light-only absolute bottom-1 end-1 inline-flex size-8 items-center justify-center rounded-full text-muted transition-colors hover:bg-mist hover:text-ink"
          >
            <svg viewBox="0 0 16 16" className="size-3" fill="currentColor" aria-hidden>
              <path className="video-play" d="M4.5 2.8v10.4L13 8z" />
              <path className="video-pause" d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" />
            </svg>
          </button>
          <Mascot pose="wave" size={300} className="lp-dark-only size-full p-[12%]" />
        </div>
        <h2 id="cta-title" className="display-1 relative">
          {t("title")}
        </h2>
        <div className="relative mt-8 flex flex-wrap justify-center gap-3">
          <DownloadButton />
          <PillLink href="/docs/install" size="lg" variant="secondary">
            {t("docs")}
          </PillLink>
        </div>
      </Reveal>
    </Section>
  );
}

export const FinalCta = withPageI18n(FinalCtaSection);
