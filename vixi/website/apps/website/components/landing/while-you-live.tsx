/*
 * Not used on the site right now (replaced by static images in the home gallery, see while-you.tsx).
 * Kept for later use, e.g. in comments, social posts or other pages: the live phone-thread gallery, one live scenario
 * per card, played one at a time by DemoRelay.
 */
import { DemoCard } from "@/components/demos/lazy";
import { DemoRelay } from "@/components/demos/relay";
import { LIVE_GALLERY_SCENARIOS } from "@/components/demos/usage";
import { scenarioMeta } from "@/components/demos/scenarios/meta";
import { demoCopy } from "@/components/demos/types";
import { Section } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";
import { Gallery } from "./client";

/** The previous "Everyday tasks" gallery: live phone threads in a snap gallery. Not mounted anywhere. */
export async function WhileYouLive({ title, lead }: { title?: string; lead?: string }) {
  const t = await getT();
  const w = t.sub("landing.whileYouLive");
  return (
    <Section tight container="none" aria-labelledby="while-live-title" className="!pt-4 sm:!pt-8">
      <div className="container-wide">
        <h2 id="while-live-title" className="max-w-[760px] text-balance font-display text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] sm:text-[40px]">
          {title ?? w("title")}
        </h2>
        <p className="lead mt-4 max-w-[680px]">{lead ?? w("lead")}</p>
      </div>
      <Gallery label={w("galleryLabel")} className="mt-8 sm:mt-10">
        <DemoRelay scroller="[data-gallery-root]">
        {LIVE_GALLERY_SCENARIOS.map((sid) => {
          const s = scenarioMeta(sid, t);
          const caption = w.has(`captions.${s.demo}.${s.key}`) ? w(`captions.${s.demo}.${s.key}`) : s.caption;
          return (
            <figure key={sid} className="w-[78%] max-w-[360px] shrink-0 snap-start sm:w-[46%] lg:w-[30%]">
              <DemoCard id={s.demo} scenario={s.key} />
              <figcaption className="mt-5 px-1">
                <span className="flex items-center gap-2 text-[15px] text-muted">
                  {demoCopy(s.demo, t).label}
                  {s.status === "soon" && <span className="rounded-full px-2 text-[12px] font-medium leading-[20px] ring-1 ring-line">{w("soon")}</span>}
                </span>
                <span className="mt-1 block text-pretty font-display text-[19px] font-semibold leading-[1.25] tracking-[-0.015em] text-ink">{caption}</span>
              </figcaption>
            </figure>
          );
        })}
        </DemoRelay>
      </Gallery>
    </Section>
  );
}
