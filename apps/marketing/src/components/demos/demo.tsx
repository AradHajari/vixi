import { type ReactNode, useMemo, useRef } from "react";

import type { MascotPose } from "../../ui/brand/poses";
import { cx } from "../../ui/cx";
import { useT, withIslandI18n } from "../../ui/i18n/provider";
import { type Film, useFilm } from "./hooks";
import { Ico } from "./icons";
import { ChatPane, Figure } from "./kit";
import { SCENES, type SceneId } from "./scenes";

export function PlayButton({ film }: { film: Film }) {
  const t = useT("demos.ui");
  return (
    <button
      type="button"
      onClick={() => film.setPaused(!film.paused)}
      hidden={film.reduced}
      className="-me-2 inline-flex size-11 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-(--d-ink) sm:me-0 sm:size-7"
      aria-label={t(film.paused ? "play" : "pause")}
    >
      <Ico name={film.paused ? "play" : "pause"} size={13} stroke={2.4} />
    </button>
  );
}

export const WindowDots = ({ className }: { className?: string }) => (
  <span className={cx("flex gap-1.5", className)} aria-hidden>
    {[0, 1, 2].map((i) => (
      <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />
    ))}
  </span>
);

/** Chat beside a surface; stacked on narrow screens. */
export const PANES =
  "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[310px_minmax(0,1fr)] @3xl:grid-cols-[minmax(320px,38%)_minmax(0,1fr)] @3xl:grid-rows-1";
export const CHAT_PANE = "border-b border-(--d-line) bg-(--d-paper) @3xl:border-b-0 @3xl:border-e";

export function WindowTitle({ pose, children }: { pose: MascotPose; children: ReactNode }) {
  return (
    <p className="pointer-events-none absolute inset-x-12 flex items-center justify-center gap-1.5 @md:inset-x-24 text-[12.5px] font-medium text-(--d-muted)">
      <Figure pose={pose} className="-my-1.5" />
      <span className="truncate">
        <span className="text-(--d-ink)">Vixi</span> · {children}
      </span>
    </p>
  );
}

export function Demo({
  scene: id,
  fresh,
  onEnd,
}: {
  scene: SceneId;
  fresh?: boolean;
  /** What to do after the last frame. Loops by default. */
  onEnd?: () => void;
}) {
  const t = useT();
  const scene = useMemo(() => SCENES[id](t), [id, t]);
  const ref = useRef<HTMLDivElement>(null);
  const film = useFilm(ref, {
    duration: scene.duration,
    fresh,
    onEnd: () => (onEnd ? onEnd() : film.seek(0)),
  });
  return (
    <div ref={ref} className="dm @container w-full" data-demo={id}>
      <div
        className="dm-card flex h-[680px] flex-col @3xl:h-[600px]"
        role="group"
        aria-label={t("demos.ui.label", { title: scene.title, prompt: scene.chat.prompt })}
      >
        <div className="relative flex h-11 shrink-0 items-center border-b border-(--d-line) bg-(--d-cloud) px-4">
          <WindowDots className="hidden @md:flex" />
          <WindowTitle pose={scene.pose}>{scene.title}</WindowTitle>
          <span className="ms-auto">
            <PlayButton film={film} />
          </span>
        </div>
        <div className={PANES}>
          <ChatPane script={scene.chat} t={film.t} className={CHAT_PANE} />
          <div className="dm-pane relative min-h-0 overflow-hidden bg-(--d-mist)" aria-hidden inert>
            {scene.surface(film.t)}
          </div>
        </div>
      </div>
    </div>
  );
}

/** One film on its own, looping. */
export const DemoIsland = withIslandI18n(Demo);
