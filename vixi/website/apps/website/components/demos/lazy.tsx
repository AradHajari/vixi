"use client";
/**
 * Lazily hydrated demos. Every scripted demo shares one large client chunk (the scenario registry: scenes,
 * surfaces, the reel). Imported through React.lazy, the server still renders the demo into the HTML (same markup,
 * no layout shift, the first frame paints with the page), but the chunk is no longer part of the page's initial
 * JavaScript: React hydrates the rest of the page first and the demo once its chunk has loaded. That keeps the hero
 * headline (the LCP) and the first interaction off the demo code's critical path.
 *
 * On the server the lazy modules are resolved at load (below), so the demos render inline in the HTML instead of
 * being streamed in later as out-of-order Suspense segments (which would paint the page first without them and then
 * push the content below down).
 *
 * Server components import the demos from here, not from the barrel ("@/components/demos").
 */
import { lazy, Suspense } from "react";
// The demos' styles are in app/site.css (render-blocking), not in the lazy chunk: a lazy chunk's CSS would load late
// and the server-rendered demo would paint unstyled first.
import type { HeroReelProps } from "./reel";
import type { DemoProps } from "./demo";
import type { DemoShowcaseProps } from "./showcase";
import type { DemoCardProps } from "./card";
import type { EduScenarioId } from "./scenarios/edu-meta";

const LazyHeroReel = lazy(() => import("./reel").then((m) => ({ default: m.HeroReel })));
const LazyDemo = lazy(() => import("./demo").then((m) => ({ default: m.Demo })));
const LazyShowcase = lazy(() => import("./showcase").then((m) => ({ default: m.DemoShowcase })));
const LazyCard = lazy(() => import("./card").then((m) => ({ default: m.DemoCard })));
const LazyEdu = lazy(() => import("./edu-demo").then((m) => ({ default: m.EduDemo })));

// Start (server) the imports now, so the components are resolved by the time a page renders. React.lazy reads a
// resolved payload synchronously; `_init` throws the pending promise the first time, which is expected here.
if (typeof window === "undefined") {
  for (const l of [LazyHeroReel, LazyDemo, LazyShowcase, LazyCard, LazyEdu] as unknown as Array<{ _init: (p: unknown) => unknown; _payload: unknown }>) {
    try { l._init(l._payload); } catch (pending) { (pending as Promise<unknown>)?.then?.(undefined, () => {}); }
  }
}

export function HeroReel(props: HeroReelProps) {
  // same box as the reel (fixed height): nothing moves when it mounts after a client-side navigation
  return (
    <Suspense fallback={<div aria-hidden className={`dm dm-card relative h-[520px] w-full sm:h-[540px] ${props.className ?? ""}`} />}>
      <LazyHeroReel {...props} />
    </Suspense>
  );
}
export function Demo(props: DemoProps) {
  return <Suspense fallback={null}><LazyDemo {...props} /></Suspense>;
}
export function DemoShowcase(props: DemoShowcaseProps) {
  return <Suspense fallback={null}><LazyShowcase {...props} /></Suspense>;
}
export function DemoCard(props: DemoCardProps) {
  return <Suspense fallback={null}><LazyCard {...props} /></Suspense>;
}
export function EduDemo(props: { id: EduScenarioId; className?: string; loop?: boolean; onEnd?: () => void }) {
  return <Suspense fallback={null}><LazyEdu {...props} /></Suspense>;
}
