"use client";
/**
 * Shared frame for the playable education demos (graph, quiz, flashcards, match, capture…). They sit inside a tool tab
 * on the education pages, so they are compact: one window card with a slim title bar, then the content. Tokens come
 * from demos.css (`.dm`), so light and dark work the same as every other demo.
 *
 * A short scripted intro (your request lands, Vixi answers) runs on the shared timeline when the card comes into view;
 * after that the widget is yours to play with. Reduced motion shows the final frame at once.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useT } from "@vixi/ui/components/i18n/provider";
import "../demos.css";
import "../edu-demo.css";
import "./edu-play.css";
import { useTimeline, type Timeline } from "../hooks";
import { Ico } from "../icons";
import { TutiFigure, cx } from "../kit";
import { streamed } from "../timeline";

/** The intro plays once: after it ends, the widget keeps its final frame even when scrolled away and back. */
export function usePlayIntro(duration: number): { ref: RefObject<HTMLDivElement | null>; tl: Timeline } {
  const ref = useRef<HTMLDivElement>(null);
  const tl = useTimeline(ref, { duration, loop: false });
  const [done, setDone] = useState(false);
  useEffect(() => { if (tl.t >= duration) setDone(true); }, [tl.t, duration]);
  return { ref, tl: done ? { ...tl, t: duration } : tl };
}

/** The window: title bar with a small Vixi and a label, then the body. `data-demo` marks it for the e2e tests. */
export function PlayWindow({ id, label, title, pose = "hello2", children, className, bodyClass, innerRef, right }: {
  id: string; label: string; title: ReactNode; pose?: string; children: ReactNode; className?: string; bodyClass?: string;
  innerRef?: RefObject<HTMLDivElement | null>; right?: ReactNode;
}) {
  return (
    <div ref={innerRef} className={cx("dm @container w-full", className)} data-demo={id}>
      <div className="dm-card flex h-full flex-col overflow-hidden" role="group" aria-roledescription="demo" aria-label={label}>
        <div className="relative flex h-10 shrink-0 items-center gap-2 border-b border-(--d-line) bg-(--d-cloud) px-3.5">
          <span className="flex gap-1.5" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-[9px] rounded-full bg-(--d-line)" />)}</span>
          <p className="pointer-events-none absolute inset-x-16 flex items-center justify-center gap-1.5 text-[12px] font-medium text-(--d-muted)">
            <TutiFigure size={26} pose={pose} className="-my-1.5" />
            <span className="truncate"><span className="text-(--d-ink)">Vixi</span> · {title}</span>
          </p>
          {right && <span className="ms-auto">{right}</span>}
        </div>
        <div className={cx("relative min-h-0 flex-1 bg-(--d-paper)", bodyClass)}>{children}</div>
      </div>
    </div>
  );
}

/** Your message in the thread. */
export function Ask({ children, at, t }: { children: ReactNode; at: number; t: number }) {
  if (t < at) return null;
  return (
    <div className="dm-rise flex justify-end">
      <p dir="auto" className="max-w-[88%] rounded-[18px] rounded-ee-[6px] bg-(--d-ink) px-3.5 py-2 text-[13.5px] leading-[19px] text-(--d-on-ink)">{children}</p>
    </div>
  );
}

/** Vixi's streamed reply text. */
export function Says({ text, at, t, wps = 22, className }: { text: string; at: number; t: number; wps?: number; className?: string }) {
  if (t < at) return null;
  const shown = streamed(text, t, at, wps);
  return (
    <p className={cx("text-[13.5px] leading-[20px]", className)} dir="auto">
      {shown}{shown.length < text.length && <span className="dm-caret text-(--d-iris)" />}
    </p>
  );
}

/** A citation chip: the file and page an answer comes from. */
export function Cite({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex max-w-full items-center gap-1 rounded-full border border-(--d-line) bg-(--d-cloud) px-2 py-0.5 text-[11.5px] font-medium text-(--d-muted)", className)}>
      <Ico name="file" size={11} /><span className="truncate">{children}</span>
    </span>
  );
}

/** A small "try it" hint that sits under an interactive widget until the visitor uses it. */
export function TryHint({ children, hidden }: { children: ReactNode; hidden?: boolean }) {
  const t = useT("demos.eduPlay.ui");
  return (
    <p className={cx("flex items-center gap-1.5 text-[11.5px] text-(--d-muted) dm-t", hidden && "opacity-0")} aria-hidden={hidden}>
      <span className="ep-tap-dot" aria-hidden />
      <span>{children ?? t("tryIt")}</span>
    </p>
  );
}
