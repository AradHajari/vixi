"use client";
import { useRef } from "react";
import { Ico } from "./icons";
import { PhoneFrame } from "./phone";
import { ChatScreen as ChatScreenLive } from "./phone-screens";
import { ChatPane, TutiFigure, cx } from "./kit";
import type { ScenarioKey } from "./scenarios";
import { useScenario } from "./hooks-i18n";
import { useTimeline } from "./hooks";
import { CodeDemo } from "./code-demo";
import { useT } from "@vixi/ui/components/i18n/provider";
import { demoMeta, type DemoId } from "./types";

export type DemoProps = {
  id: DemoId;
  /** Which of the category's three scenarios to play (default "a"). See usage.ts for where each one plays. */
  scenario?: ScenarioKey;
  /** Play when scrolled into view (default true). When false, shows the finished frame with a play button. */
  autoplay?: boolean;
  className?: string;
  /** Loop forever (default true). The showcase turns this off to advance instead. */
  loop?: boolean;
  onEnd?: () => void;
  onProgress?: (p: number) => void;
  /** "window" (default): two-pane app window that stacks on narrow widths. "phone": the chat thread in a phone frame. */
  variant?: "window" | "phone";
};

/** One scripted product film in a window-like card. The coding film (code.a) has its own engine switch: CodeDemo. */
export function Demo(props: DemoProps) {
  if (props.id === "code" && (props.scenario ?? "a") === "a") return <CodeDemo variant={props.variant} className={props.className} onEnd={props.onEnd} />;
  return <DemoFilm {...props} />;
}

/** Fixed height per layout: zero layout shift. */
function DemoFilm({ id, scenario = "a", autoplay = true, className, loop = true, onEnd, onProgress, variant = "window" }: DemoProps) {
  const { scene, meta: sm } = useScenario(id, scenario);
  const tr = useT("demos.ui");
  const meta = { ...demoMeta(id), title: sm.title, prompt: sm.prompt, status: sm.status };
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration: scene.duration, autoplay, loop, onEnd, onProgress });
  const { Surface } = scene;
  const t = tl.t;
  if (variant === "phone") {
    return (
      <div ref={ref} className={cx("dm flex justify-center", className)} data-demo={id} data-scenario={scenario} role="group" aria-roledescription="demo" aria-label={tr("demoLabel", { title: meta.title, prompt: meta.prompt })}>
        <PhoneFrame width={320}>
          <ChatScreenLive id={id} scenario={scenario} t={t} action={tl.reduced ? undefined : (
            <button type="button" onClick={tl.toggle} className="-me-1 inline-flex size-8 items-center justify-center rounded-full text-(--d-muted) focus-visible:outline-2 focus-visible:outline-(--d-iris)" aria-label={tl.playing ? tr("pauseDemo") : tr("playDemo")}>
              <Ico name={tl.playing ? "pause" : "play"} size={13} stroke={2.4} />
            </button>
          )} />
        </PhoneFrame>
      </div>
    );
  }
  return (
    <div ref={ref} className={cx("dm @container w-full", className)} data-demo={id} data-scenario={scenario}>
      <div className="dm-card flex h-[680px] flex-col @3xl:h-[600px]" role="group" aria-roledescription="demo" aria-label={tr("demoLabel", { title: meta.title, prompt: meta.prompt })}>
        <div className="relative flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-4">
          <span className="flex gap-1.5" aria-hidden>
            {[0, 1, 2].map((i) => <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />)}
          </span>
          <p className="pointer-events-none absolute inset-x-24 flex items-center justify-center gap-1.5 text-[12.5px] font-medium text-(--d-muted)">
            <TutiFigure size={30} pose={meta.pose} className="-my-1.5" />
            <span className="truncate"><span className="text-(--d-ink)">Vixi</span> · {scene.appLabel}</span>
          </p>
          <span className="ms-auto flex items-center gap-2">
            <button
              type="button" onClick={tl.toggle} hidden={tl.reduced}
              className="-me-2 inline-flex size-11 items-center justify-center rounded-full text-(--d-muted) sm:me-0 sm:size-7 transition-colors hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris)"
              aria-label={tl.playing ? tr("pauseDemo") : tr("playDemo")}
            >
              <Ico name={tl.playing ? "pause" : "play"} size={13} stroke={2.4} />
            </button>
          </span>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[310px_minmax(0,1fr)] @3xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)] @3xl:grid-rows-1">
          <ChatPane script={scene.chat} t={t} className="border-b border-(--d-line) bg-(--d-paper) @3xl:border-b-0 @3xl:border-e" />
          <div className="dm-pane relative min-h-0 overflow-hidden bg-(--d-mist)" aria-hidden inert>
            <Surface t={t} />
          </div>
        </div>
      </div>
    </div>
  );
}

