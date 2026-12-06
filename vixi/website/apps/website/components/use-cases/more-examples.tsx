import { DemoCard } from "@/components/demos/lazy";
import { DemoRelay, RelayToggle } from "@/components/demos/relay";
import { scenarioMeta, type ScenarioId } from "@/components/demos/scenarios/meta";
import { Badge } from "@/components/pages/badge";
import { Reveal } from "@/components/marketing";
import { getT } from "@/lib/i18n/server";

/**
 * "More examples" under a use case's main demo: the category's other scenarios as two compact live phone cards,
 * each with its one-line caption. DemoRelay plays them one at a time (b, then c, then b again) and only while the
 * pair is on screen; the resting card shows its first or final frame. Fixed aspect cards: no layout shift.
 */
export async function MoreExamples({ ids }: { ids: readonly ScenarioId[] }) {
  if (!ids.length) return null;
  const tr = await getT();
  return (
    <div className="mt-20 lg:mt-24" aria-labelledby="more-examples">
      <Reveal>
        <h3 id="more-examples" className="text-center font-display text-[24px] font-semibold tracking-[-0.022em] text-ink sm:text-[28px]">{tr("useCasePage.moreExamples")}</h3>
      </Reveal>
      <DemoRelay scroller="[data-examples-root]">
      <div data-examples-root className="mx-auto mt-8 grid max-w-[760px] gap-x-6 gap-y-10 sm:mt-10 sm:grid-cols-2">
          {ids.map((id, i) => {
            const s = scenarioMeta(id, tr);
            return (
              <Reveal as="figure" key={id} index={i} className="mx-auto w-full max-w-[340px]">
                <DemoCard id={s.demo} scenario={s.key} />
                <figcaption className="mt-4 px-1">
                  <span className="flex items-center gap-2">
                    <span className="text-pretty font-display text-[17px] font-semibold leading-[1.3] tracking-[-0.012em] text-ink">{s.title}</span>
                    {s.status === "soon" && <Badge tone="soon" />}
                  </span>
                  <span className="mt-1 block text-pretty text-[15px] leading-snug text-muted">{s.caption}</span>
                </figcaption>
              </Reveal>
            );
          })}
      </div>
      <div className="mt-6 flex justify-center"><RelayToggle /></div>
      </DemoRelay>
    </div>
  );
}
