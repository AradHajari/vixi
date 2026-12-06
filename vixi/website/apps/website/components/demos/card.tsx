"use client";
import { useEffect, useRef, useState } from "react";
import { Ico } from "./icons";
import { ChatPane, TutiFigure, cx } from "./kit";
import { scenarioId, type ScenarioKey } from "./scenarios";
import { useScenario } from "./hooks-i18n";
import { useTimeline, useReducedMotion } from "./hooks";
import { useRelay as useRelayProbe, useRelayCard } from "./relay";
import { Clock, bindHoverSpeed } from "./timeline";
import type { ChatScript } from "./kit";
import { useT } from "@vixi/ui/components/i18n/provider";
import { demoMeta, type DemoId } from "./types";

export type DemoCardProps = {
  id: DemoId;
  /** Which scenario to play (default "a"). */
  scenario?: ScenarioKey;
  className?: string;
  /** Selector for the horizontal scroller this card lives in; off-scroller cards hold their first frame. */
  rootClosest?: string;
};

function Shell({ id, scenario, label, chat, t, className, cardRef }: { id: DemoId; scenario: ScenarioKey; label: string; chat: ChatScript; t: number; className?: string; cardRef: React.RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={cardRef} data-demo={id} data-scenario={scenario} role="img" aria-label={label}
      className={cx("dm @container relative aspect-[4/5] overflow-hidden rounded-[28px] bg-(--d-mist) ring-1 ring-inset ring-(--d-line)", className)}>
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[45%] bg-[linear-gradient(180deg,transparent,color-mix(in_oklab,var(--d-violet)_9%,transparent)_55%,color-mix(in_oklab,var(--d-sky)_9%,transparent))]" />
      <div aria-hidden inert className="absolute inset-x-[7%] top-[7%] bottom-0 flex flex-col overflow-hidden rounded-t-[26px] border border-b-0 border-(--d-line) bg-(--d-paper) shadow-[var(--d-shadow)]">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--d-line) px-3">
          <Ico name="chevron" size={15} className="rotate-180 text-(--d-muted) rtl:rotate-0" />
          <span className="flex flex-1 items-center justify-center gap-1.5 text-[13.5px] font-semibold"><TutiFigure size={30} pose={demoMeta(id).pose} className="-my-1" />Vixi</span>
          <Ico name="dots" size={15} className="text-(--d-muted)" stroke={3} />
        </div>
        <ChatPane script={chat} t={t} phone className="min-h-0 flex-1" />
      </div>
    </div>
  );
}

/** Inside a DemoRelay: plays when the relay hands it the turn, then passes it on; rests on its first or final frame. */
function RelayCard(p: DemoCardProps & { scenario: ScenarioKey }) {
  const ref = useRef<HTMLDivElement>(null);
  const { scene, meta } = useScenario(p.id, p.scenario);
  const tr = useT("demos.ui");
  const key = scenarioId(p.id, p.scenario);
  const relay = useRelayCard(ref, key)!;
  const reduced = useReducedMotion();
  const [t, setT] = useState(0);
  const clock = useRef<Clock | null>(null);
  const endRef = useRef(() => {});
  endRef.current = () => relay.ended(key);
  if (!clock.current) clock.current = new Clock({ duration: scene.duration, loop: false, onTick: (v) => setT((q) => (Math.floor(q / 40) === Math.floor(v / 40) && v !== scene.duration ? q : v)), onEnd: () => setTimeout(() => endRef.current(), 0) });
  useEffect(() => bindHoverSpeed(ref.current, (v) => { if (clock.current) clock.current.speed = v; }), []);
  const mine = relay.active === key;
  // Taking the turn always starts the film from the top.
  useEffect(() => { if (mine) clock.current!.seek(0); }, [mine]);
  useEffect(() => {
    const c = clock.current!;
    if (mine && relay.live) c.play(); else c.pause();
    return () => c.pause();
  }, [mine, relay.live]);
  return <Shell id={p.id} scenario={p.scenario} label={tr("cardLabel", { title: meta.title, prompt: meta.prompt })} chat={scene.chat} t={reduced ? scene.duration : t} className={p.className} cardRef={ref} />;
}

/** On its own: loops while on screen (and inside `rootClosest`, if given); otherwise rests on its first frame. */
function LoopCard(p: DemoCardProps & { scenario: ScenarioKey }) {
  const ref = useRef<HTMLDivElement>(null);
  const { scene, meta } = useScenario(p.id, p.scenario);
  const tr = useT("demos.ui");
  const tl = useTimeline(ref, { duration: scene.duration, loop: true, rootClosest: p.rootClosest });
  return <Shell id={p.id} scenario={p.scenario} label={tr("cardLabel", { title: meta.title, prompt: meta.prompt })} chat={scene.chat} t={tl.t} className={p.className} cardRef={ref} />;
}

/**
 * A portrait card with Vixi's phone chat for one scenario, live. Fixed aspect (no layout shift). Inside a DemoRelay
 * the cards take turns; on its own a card loops while visible. Reduced motion shows the finished thread.
 */
export function DemoCard({ scenario = "a", ...p }: DemoCardProps) {
  const relay = useRelayProbe();
  return relay ? <RelayCard {...p} scenario={scenario} /> : <LoopCard {...p} scenario={scenario} />;
}
