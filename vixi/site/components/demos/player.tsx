"use client";
import { useMemo, useRef } from "react";
import { Mascot } from "@/components/brand/mascot";
import { cx } from "@/lib/cx";
import { ChatColumn } from "./chat";
import { useDemoClock } from "./clock";
import { PaneView } from "./panes";
import { timeline } from "./timeline";
import type { DemoUi, Scene } from "./types";
import "./demos.css";

/**
 * One product demo in an app window: title bar (Vixi · topic, play/pause), the chat column and the work pane(s).
 * Two columns from 768 px of window width, stacked below that. Fixed height, so nothing on the page moves.
 * The animated content is aria-hidden; the window's label (topic + request) is its text alternative.
 */
export function DemoPlayer({ scene, ui, className }: { scene: Scene; ui: DemoUi; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const tl = useMemo(() => timeline(scene), [scene]);
  const clock = useDemoClock(ref, tl.end);
  const t = clock.t;
  const label = ui.label.replace("{topic}", scene.topic).replace("{prompt}", scene.chat.prompt);
  return (
    <div ref={ref} className={cx("dm @container w-full", className)}>
      <div className="dm-card flex h-[680px] flex-col @3xl:h-[600px]" role="group" aria-roledescription="demo" aria-label={label}>
        <div className="relative flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-4">
          <span className="flex gap-1.5" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />)}</span>
          <p className="pointer-events-none absolute inset-x-24 flex items-center justify-center gap-1.5 text-[12.5px] font-medium text-(--d-muted)">
            <Mascot pose={scene.pose} size={44} className="-my-2 size-11 object-contain" />
            <span className="truncate"><span className="text-ink">Vixi</span> · {scene.topic}</span>
            {scene.soon && <span className="ms-1 shrink-0 rounded-full bg-(--d-iris-soft) px-2 py-0.5 text-[11.5px] font-medium text-(--d-iris-text)">{ui.comingSoon}</span>}
          </p>
          <button type="button" onClick={clock.toggle} hidden={clock.reduced}
            className="-me-2 ms-auto inline-flex size-11 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-ink"
            aria-label={clock.playing ? ui.pause : ui.play}>
            <svg viewBox="0 0 16 16" className="size-3" fill="currentColor" aria-hidden>
              {clock.playing ? <path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" /> : <path d="M4.5 2.8v10.4L13 8z" />}
            </svg>
          </button>
        </div>
        <div aria-hidden className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[310px_minmax(0,1fr)] @3xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)] @3xl:grid-rows-1">
          <ChatColumn chat={scene.chat} tl={tl} t={t} ui={ui} className="border-b border-(--d-line) @3xl:border-b-0 @3xl:border-e" />
          <div inert className={cx("grid min-h-0 overflow-hidden", scene.panes.length > 1 && "@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] @3xl:[&>*+*]:border-s [&>*+*]:border-(--d-line)")}>
            {scene.panes.map((p, i) => <div key={i} className={cx("flex min-h-0", i > 0 && "hidden @3xl:flex")}><PaneView pane={p} t={t} tl={tl} ui={ui} /></div>)}
          </div>
        </div>
      </div>
    </div>
  );
}
