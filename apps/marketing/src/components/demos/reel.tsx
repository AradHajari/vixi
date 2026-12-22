import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../../ui/cx";
import { useT, withIslandI18n } from "../../ui/i18n/provider";
import { useFilm } from "./hooks";
import { Ico } from "./icons";
import { Figure, HiddenPane } from "./kit";
import { FILM_DURATION, FilmView, REEL, type ReelFilm } from "./reel-films";

const useClientLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

const TOTAL = REEL.length * FILM_DURATION;
const CROSSFADE_MS = 320;

type Phase = "in" | "out" | "still";
const phaseClass = (phase: Phase) =>
  phase === "in" ? "dm-reel-in" : phase === "out" ? "dm-reel-out" : undefined;

function Label({ film, index, phase }: { film: ReelFilm; index: number; phase: Phase }) {
  const t = useT("demos.reel");
  return (
    <span
      className={cx("flex min-w-0 items-center gap-2.5 [grid-area:1/1]", phaseClass(phase))}
      aria-hidden={phase === "out" || undefined}
    >
      <Figure pose={film.pose} size={32} className="-my-1" />
      <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">
        {t(`films.${film.id}.label`)}
      </span>
      <span className="ms-auto shrink-0 text-[12px] tabular-nums text-(--d-muted)" aria-hidden>
        {index + 1} / {REEL.length}
      </span>
    </span>
  );
}

/** Its frames change many times a second, so it is hidden from assistive tech; the reel describes it. */
function Scene({ film, at, phase }: { film: ReelFilm; at: number; phase: Phase }) {
  return (
    <div
      className={cx(
        "absolute inset-0 flex flex-col gap-2 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-5 [scrollbar-width:thin] sm:px-5",
        phaseClass(phase),
      )}
      aria-hidden
      inert={phase === "out"}
      tabIndex={-1}
    >
      <HiddenPane.Provider value>
        <FilmView film={film} at={at} still={phase === "still"} />
      </HiddenPane.Provider>
    </div>
  );
}

/** The hero's window: short films back to back, with a segment for each on top. */
function Reel() {
  const t = useT("demos.reel");
  const ref = useRef<HTMLDivElement>(null);
  const film = useFilm(ref, { duration: TOTAL, rewind: false, onEnd: () => film.seek(0) });
  /** Reduced motion: the visitor steps through the finished frames instead. */
  const [manual, setManual] = useState(0);
  const still = film.reduced || !film.started;
  const index = still ? manual : Math.min(REEL.length - 1, Math.floor(film.t / FILM_DURATION));
  const at = still ? FILM_DURATION : film.t - index * FILM_DURATION;
  const current = REEL[index]!;

  const [leaving, setLeaving] = useState<number>();
  const last = useRef(index);
  useClientLayoutEffect(() => {
    if (last.current === index) return;
    setLeaving(last.current);
    last.current = index;
    const timer = setTimeout(() => setLeaving(undefined), CROSSFADE_MS);
    return () => clearTimeout(timer);
  }, [index]);
  const previous = leaving === undefined || still ? undefined : REEL[leaving];

  const jump = (to: number) => {
    const next = (to + REEL.length) % REEL.length;
    setManual(next);
    film.seek(next * FILM_DURATION);
    film.setPaused(false);
  };
  const copy = (id: string) => t.sub(`films.${id}`);
  const summary = copy(current.id);

  return (
    <div
      ref={ref}
      className="dm dm-card relative flex h-[568px] w-full flex-col sm:h-[556px]"
      role="region"
      aria-label={t("region")}
      data-reel={current.id}
    >
      <div className="flex gap-1 px-4 pt-3.5 sm:px-5" role="group" aria-label={t("choose")}>
        {REEL.map((entry, i) => {
          const fill = i < index ? 1 : i > index ? 0 : still ? 1 : at / FILM_DURATION;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => jump(i)}
              aria-label={copy(entry.id)("label")}
              aria-current={i === index ? "step" : undefined}
              className="group flex h-7 flex-1 cursor-pointer items-center rounded-full"
            >
              <span className="relative h-[3px] w-full overflow-hidden rounded-full bg-(--d-line) transition-[height] duration-200 group-hover:h-[5px]">
                <span
                  className="absolute inset-y-0 start-0 w-full origin-left rounded-full bg-(--d-ink)"
                  style={{ transform: `scaleX(${fill})`, opacity: i === index ? 0.85 : 0.5 }}
                />
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex h-11 items-center gap-2.5 px-4 sm:px-5">
        <span className="grid min-w-0 flex-1 items-center">
          {previous && (
            <Label key={`out-${previous.id}`} film={previous} index={leaving!} phase="out" />
          )}
          <Label key={current.id} film={current} index={index} phase={still ? "still" : "in"} />
        </span>
        {film.reduced ? (
          <span className="flex">
            {([-1, 1] as const).map((step) => (
              <button
                key={step}
                type="button"
                onClick={() => jump(index + step)}
                aria-label={t(step < 0 ? "previous" : "next")}
                className="inline-flex size-9 items-center justify-center rounded-full text-(--d-muted) hover:bg-(--d-mist) hover:text-(--d-ink)"
              >
                <Ico
                  name="chevron"
                  size={15}
                  stroke={2.2}
                  className={step < 0 ? "rotate-180" : undefined}
                />
              </button>
            ))}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => film.setPaused(!film.paused)}
            aria-label={t(film.paused ? "play" : "pause")}
            className="-me-2 inline-flex size-9 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-(--d-ink)"
          >
            <Ico name={film.paused ? "play" : "pause"} size={13} stroke={2.4} />
          </button>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden pt-1">
        {previous && (
          <Scene key={`out-${previous.id}`} film={previous} at={FILM_DURATION} phase="out" />
        )}
        <Scene key={current.id} film={current} at={at} phase={still ? "still" : "in"} />
        <p className="sr-only">
          {t("summary", {
            label: summary("label"),
            request: summary("request"),
            steps: summary.raw<string[]>("steps").join(". "),
          })}
        </p>
      </div>
    </div>
  );
}

export const ReelIsland = withIslandI18n(Reel);
