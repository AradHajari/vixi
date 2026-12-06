import { getMessages, getTranslations } from "next-intl/server";
import { PrismGlow } from "@/components/brand/mascot";
import { PillLink } from "@/components/marketing/section";
import { SIGN_UP_URL } from "@/lib/site";
import { HeroReel, type ReelSlide, type ReelStrings } from "./part1/hero-reel";
import "./part1/part1.css";

/** Headline left; on the right, the reel of short feature demos. */
export async function Hero() {
  const t = await getTranslations("home.hero");
  const tc = await getTranslations("common.brand");
  const messages = (await getMessages()) as unknown as { home: { reel: ReelStrings & { slides: ReelSlide[] } } };
  const { slides, ...strings } = messages.home.reel;
  const tagline = tc("tagline");
  return (
    <section className="relative overflow-hidden bg-paper text-ink" aria-labelledby="hero-title">
      <PrismGlow className="-end-40 top-10 hidden lg:block" size={620} blur={110} style={{ opacity: "calc(var(--glow-opacity) * .4)" }} />
      <div className="container-wide relative grid grid-cols-[minmax(0,1fr)] items-center gap-y-10 pb-16 pt-12 sm:gap-y-12 sm:pt-16 lg:min-h-[min(820px,calc(100svh-56px))] lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)] lg:gap-x-16 lg:pb-20 lg:pt-10">
        <div className="flex min-w-0 flex-col items-center text-center lg:items-start lg:text-start">
          <h1 id="hero-title" className="display-1 max-w-[13ch] text-[clamp(38px,11vw,50px)] sm:text-[clamp(44px,6.4vw,80px)] lg:text-[clamp(52px,5.2vw,74px)]">
            {tagline.split("Vixi").flatMap((part, i) => (i === 0 ? [part] : [<span key={i} className="aurora-text">Vixi</span>, part]))}
          </h1>
          <p className="lead mt-6 max-w-[34rem]">{t("lead")}</p>
          <div className="mt-8 flex w-full flex-col items-stretch gap-3 min-[360px]:w-auto min-[360px]:flex-row min-[360px]:flex-wrap min-[360px]:justify-center lg:justify-start">
            <PillLink href={SIGN_UP_URL} size="lg">{t("getVixi")}</PillLink>
            <PillLink href="#demos" size="lg" variant="secondary" chevron>{t("seeItWork")}</PillLink>
          </div>
          <p className="mt-5 text-balance text-[14px] text-muted">{t("availability")}</p>
        </div>
        <div className="animate-fade relative mx-auto w-full min-w-0 max-w-[560px]">
          <HeroReel slides={slides} strings={strings} />
        </div>
      </div>
    </section>
  );
}
