"use client";
import { useRef } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { resolveScene } from "./i18n";
import { Ico } from "./icons";
import { PhoneFrame } from "./phone";
import { ChatPane, TutiFigure, cx } from "./kit";
import { useTimeline } from "./hooks";
import { EDU_SCENES } from "./scenarios/edu-index";
import { eduMeta, type EduScenarioId } from "./scenarios/edu-meta";

/**
 * The education films (`/for/students`, `/for/teachers`), on the shared engine: the same clock, chat pane and tokens as
 * <Demo>. The window has the task's mascot in its title bar, no profile block and no earlier history, and a flush app
 * pane on the right. Phones get the chat thread alone in a phone frame. Only the visible one plays.
 */
export function EduDemo({ id, className, loop, onEnd }: { id: EduScenarioId; className?: string; loop?: boolean; onEnd?: () => void }) {
  return (
    <div className={className}>
      <div className="hidden md:block"><EduFilm id={id} variant="window" loop={loop} onEnd={onEnd} /></div>
      <div className="md:hidden"><EduFilm id={id} variant="phone" loop={loop} onEnd={onEnd} /></div>
    </div>
  );
}

function EduFilm({ id, variant, loop, onEnd }: { id: EduScenarioId; variant: "window" | "phone"; loop?: boolean; onEnd?: () => void }) {
  const tr = useT();
  const ui = tr.sub("demos.edu.ui");
  const scene = resolveScene(EDU_SCENES[id], tr);
  const meta = eduMeta(id, tr);
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration: scene.duration, loop, onEnd });
  const { Surface } = scene;
  const t = tl.t;
  const label = ui("label", { title: meta.title, prompt: meta.prompt });

  if (variant === "phone") {
    return (
      <div ref={ref} className="dm flex justify-center" data-demo={id} role="group" aria-roledescription="demo" aria-label={label}>
        <PhoneFrame width={320}>
          <div className="flex h-full flex-col">
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3">
              <Ico name="chevron" size={16} className="rotate-180 text-(--d-muted) rtl:rotate-0" />
              <span className="flex flex-1 items-center justify-center gap-1.5 text-[14px] font-semibold"><TutiFigure size={32} pose={meta.pose} className="-my-1" />Vixi</span>
              <button type="button" onClick={tl.toggle} hidden={tl.reduced} className="-me-1 inline-flex size-8 items-center justify-center rounded-full text-(--d-muted)" aria-label={tl.playing ? ui("pause") : ui("play")}>
                <Ico name={tl.playing ? "pause" : "play"} size={13} stroke={2.4} />
              </button>
            </div>
            <ChatPane script={scene.chat} t={t} phone className="min-h-0 flex-1 pb-3" />
          </div>
        </PhoneFrame>
      </div>
    );
  }

  return (
    <div ref={ref} className="dm @container w-full" data-demo={id}>
      <div className="dm-card flex h-[680px] flex-col @3xl:h-[620px]" role="group" aria-roledescription="demo" aria-label={label}>
        <div className="relative flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-4">
          <span className="flex gap-1.5" aria-hidden>
            {[0, 1, 2].map((i) => <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />)}
          </span>
          <p className="pointer-events-none absolute inset-x-24 flex items-center justify-center gap-1.5 text-[12.5px] font-medium text-(--d-muted)">
            <TutiFigure size={30} pose={meta.pose} className="-my-1.5" />
            <span className="truncate"><span className="text-(--d-ink)">Vixi</span> · {scene.appLabel}</span>
          </p>
          <button
            type="button" onClick={tl.toggle} hidden={tl.reduced}
            className="-me-2 ms-auto inline-flex size-11 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris) sm:me-0 sm:size-7"
            aria-label={tl.playing ? ui("pause") : ui("play")}
          >
            <Ico name={tl.playing ? "pause" : "play"} size={13} stroke={2.4} />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[300px_minmax(0,1fr)] @3xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)] @3xl:grid-rows-1">
          <ChatPane script={scene.chat} t={t} className="border-b border-(--d-line) bg-(--d-paper) @3xl:border-b-0 @3xl:border-e" />
          <div className={cx("relative min-h-0 overflow-hidden bg-(--d-paper)")} aria-hidden inert>
            <Surface t={t} />
          </div>
        </div>
      </div>
    </div>
  );
}
