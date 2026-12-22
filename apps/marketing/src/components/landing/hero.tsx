import type { ReactNode } from "react";

import { withPageI18n } from "../../ui/i18n/page";
import { useT } from "../../ui/i18n/provider";
import { PillLink, PrismGlow } from "../marketing";
import { DownloadButton } from "./download-button";

/** Headline on the left; `children` is the demo reel on the right. */
function HeroSection({ children }: { children: ReactNode }) {
  const t = useT();
  const h = t.sub("landing.hero");
  const [before, after] = t("brand.tagline").split("Vixi");
  return (
    <section className="relative overflow-hidden bg-paper text-ink" aria-labelledby="hero-title">
      <PrismGlow
        className="-end-40 top-10 hidden lg:block"
        size={620}
        blur={110}
        style={{ opacity: "calc(var(--glow-opacity) * .4)" }}
      />
      <div className="container-wide relative grid grid-cols-[minmax(0,1fr)] items-center gap-y-10 pb-16 pt-12 sm:gap-y-12 sm:pt-16 lg:min-h-[min(820px,calc(100svh-56px))] lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)] lg:gap-x-16 lg:pb-20 lg:pt-10">
        <div className="flex min-w-0 flex-col items-center text-center lg:items-start lg:text-start">
          <h1
            id="hero-title"
            className="display-1 max-w-[13ch] text-[clamp(38px,11vw,50px)] sm:text-[clamp(44px,6.4vw,80px)] lg:text-[clamp(52px,5.2vw,74px)]"
          >
            {before}
            <span className="aurora-text">Vixi</span>
            {after}
          </h1>
          <p className="lead mt-6 max-w-[34rem]">{h("lead")}</p>
          <div className="mt-8 flex w-full flex-col items-stretch gap-3 min-[360px]:w-auto min-[360px]:flex-row min-[360px]:flex-wrap min-[360px]:justify-center lg:justify-start">
            <DownloadButton />
            <PillLink href="#demos" size="lg" variant="secondary" chevron>
              {h("seeItWork")}
            </PillLink>
          </div>
          <p className="mt-5 text-balance text-[14px] text-muted">
            {h("availability").replaceAll(" ·", "\u00a0·")}
          </p>
        </div>
        <div className="animate-fade relative mx-auto w-full min-w-0 max-w-[560px]">{children}</div>
      </div>
    </section>
  );
}

export const Hero = withPageI18n(HeroSection);
