"use client";
import { useRef, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { useTimeline } from "@/components/demos/hooks";
import { Ico } from "@/components/demos/icons";
import { ChatPane, TutiFigure, cx, type ChatScript } from "@/components/demos/kit";
import "@/components/demos/demos.css";
import "../work.css";

/** One Vixi AI for Work film: the chat script, the right-hand surface (a pure function of t) and its length. */
export type FilmDef = {
  id: string;
  /** Short tab label. */
  tab: string;
  title: string;
  prompt: string;
  appLabel: string;
  duration: number;
  chat: ChatScript;
  Surface: (p: { t: number }) => ReactNode;
};

/**
 * The window a film plays in: same card, title bar, chat pane and fixed heights as the home demos (components/demos/demo.tsx).
 * Plays only in view, rewinds when scrolled away, shows the final frame under reduced motion.
 */
export function FilmPlayer({ film, loop = true, onEnd, at }: { film: FilmDef; loop?: boolean; onEnd?: () => void; /** Review only: freeze the film at this time (ms). */ at?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const tr = useT("demos.ui");
  const tl = useTimeline(ref, { duration: film.duration, loop, onEnd });
  const { Surface } = film;
  return (
    <div ref={ref} className="dm @container w-full" data-work-film={film.id}>
      <div className="dm-card flex h-[740px] flex-col @2xl:h-[600px]" role="group" aria-roledescription="demo" aria-label={tr("demoLabel", { title: film.title, prompt: film.prompt })}>
        <div className="relative flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-4">
          <span className="flex gap-1.5" aria-hidden>
            {[0, 1, 2].map((i) => <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />)}
          </span>
          <p className="pointer-events-none absolute inset-x-24 flex items-center justify-center gap-1.5 text-[12.5px] font-medium text-(--d-muted)">
            <TutiFigure size={30} pose="hello2" className="-my-1.5" />
            <span className="truncate"><span className="text-(--d-ink)">Vixi</span> · {film.appLabel}</span>
          </p>
          <button type="button" onClick={tl.toggle} hidden={tl.reduced}
            className="-me-2 ms-auto inline-flex size-11 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris) sm:me-0 sm:size-7"
            aria-label={tl.playing ? tr("pauseDemo") : tr("playDemo")}>
            <Ico name={tl.playing ? "pause" : "play"} size={13} stroke={2.4} />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[310px_minmax(0,1fr)] @2xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)] @2xl:grid-rows-1">
          <ChatPane script={film.chat} t={at ?? tl.t} className={cx("border-b border-(--d-line) bg-(--d-paper) @2xl:border-b-0 @2xl:border-e")} />
          <div className="dm-pane relative min-h-0 overflow-hidden bg-(--d-mist)" aria-hidden inert>
            <Surface t={at ?? tl.t} />
          </div>
        </div>
      </div>
    </div>
  );
}
