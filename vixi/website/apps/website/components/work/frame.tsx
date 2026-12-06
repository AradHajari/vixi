"use client";
import { useRef, type ReactNode } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import { useTimeline } from "@/components/demos/hooks";
import { Ico } from "@/components/demos/icons";
import { cx, Spinner } from "@/components/demos/kit";
import "@/components/demos/demos.css";
import "./work.css";

/**
 * The window every Vixi AI for Work demo plays in: the same dm-card, title bar and play/pause button as the home page
 * demos (components/demos/demo.tsx). The body is a pure function of `t` (ms). It plays only in view, rewinds when
 * scrolled away, and shows the final frame under reduced motion. Fixed heights per breakpoint, so no layout shift.
 * The moving body is hidden from assistive tech; the group label (title + one-sentence summary) describes it.
 */
export function WorkDemo({
  id, title, summary, bar, duration, className, bodyClassName, children,
}: {
  id: string; title: string; summary: string; bar: ReactNode; duration: number; className?: string; bodyClassName?: string;
  children: (t: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration });
  const tr = useT("teams.demo");
  return (
    <div ref={ref} className={cx("dm @container w-full", className)} data-work-demo={id}>
      <div className="dm-card flex flex-col" role="group" aria-roledescription="demo" aria-label={tr("label", { title, summary })}>
        <div className="relative flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-4">
          <span className="flex gap-1.5" aria-hidden>
            {[0, 1, 2].map((i) => <span key={i} className="size-[10px] rounded-full bg-(--d-line)" />)}
          </span>
          <div className="pointer-events-none absolute inset-x-20 flex items-center justify-center gap-1.5 text-[12.5px] font-medium text-(--d-muted)" aria-hidden>
            {bar}
          </div>
          <button
            type="button" onClick={tl.toggle} hidden={tl.reduced}
            className="-me-2 ms-auto inline-flex size-11 items-center justify-center rounded-full text-(--d-muted) transition-colors hover:bg-(--d-mist) hover:text-(--d-ink) focus-visible:outline-2 focus-visible:outline-(--d-iris) sm:me-0 sm:size-7"
            aria-label={tl.playing ? tr("pause") : tr("play")}
          >
            <Ico name={tl.playing ? "pause" : "play"} size={13} stroke={2.4} />
          </button>
        </div>
        <div className={cx("relative min-h-0 overflow-hidden", bodyClassName)} aria-hidden inert>
          {children(tl.t)}
        </div>
      </div>
    </div>
  );
}

/** 0 → 1 visibility helper: renders children once `t` passes `at`, with the shared rise animation. */
export function At({ t, at, children, className, as = "div" }: { t: number; at: number; children: ReactNode; className?: string; as?: "div" | "li" | "span" }) {
  if (t < at) return null;
  const Tag = as;
  return <Tag className={cx("dm-rise", className)}>{children}</Tag>;
}

/** Step marker, same style as the demo kit: a plain green check when done, a small muted spinner while running. */
export function StepDot({ done, className }: { done: boolean; className?: string }) {
  return done ? (
    <Ico name="check" size={14} stroke={2.6} className={cx("shrink-0 text-(--d-success-text)", className)} />
  ) : (
    <Spinner size={12} className={cx("shrink-0 text-(--d-muted)", className)} />
  );
}
