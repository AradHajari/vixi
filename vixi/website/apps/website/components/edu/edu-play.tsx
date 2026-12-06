"use client";
/**
 * The playable education demos by id, so server pages (lib/edu.ts) can name them as data. Each one mounts only when it
 * comes near the viewport (LazyMount): until then a tinted placeholder of the same height holds its place, so nothing
 * jumps and nothing offscreen runs.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CaptureDemo } from "@/components/demos/edu-play/capture-demo";
import { FlashcardsDemo } from "@/components/demos/edu-play/flashcards-demo";
import { GraphDemo } from "@/components/demos/edu-play/graph-demo";
import { LmsDemo } from "@/components/demos/edu-play/lms-demo";
import { MatchDemo } from "@/components/demos/edu-play/match-demo";
import { PlanDemo } from "@/components/demos/edu-play/plan-demo";
import { QuizDemo } from "@/components/demos/edu-play/quiz-demo";
import { ReviewDemo } from "@/components/demos/edu-play/review-demo";
import { cx } from "@vixi/ui/lib/cx";
import type { PlayId } from "@/lib/edu";

const PLAYS: Record<PlayId, () => ReactNode> = {
  graph: () => <GraphDemo />,
  quiz: () => <QuizDemo />,
  cards: () => <FlashcardsDemo />,
  match: () => <MatchDemo />,
  capture: () => <CaptureDemo />,
  plan: () => <PlanDemo />,
  review: () => <ReviewDemo />,
  lms: () => <LmsDemo />,
};

/** Renders `children` once the box is within `margin` of the viewport; before that, an empty box of `minHeight`. */
export function LazyMount({ children, minHeight, margin = "300px", className }: { children: ReactNode; minHeight: number; margin?: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setOn(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setOn(true); io.disconnect(); } }, { rootMargin: margin });
    io.observe(el);
    return () => io.disconnect();
  }, [margin]);
  return <div ref={ref} className={cx("w-full", className)} style={on ? undefined : { minHeight }}>{on ? children : null}</div>;
}

export function EduPlay({ id, lazy = true }: { id: PlayId; lazy?: boolean }) {
  const node = PLAYS[id]();
  return lazy ? <LazyMount minHeight={560}>{node}</LazyMount> : <>{node}</>;
}
