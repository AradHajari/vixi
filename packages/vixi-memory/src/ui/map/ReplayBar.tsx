import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { activeCountAt, type Replay, REPLAY_MS, type ReplayTimeline } from "./replay.ts";
import type { MemoryMapLabels } from "./types.ts";

const SPEEDS = [1, 2, 4] as const;
const STEPS = 1000;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const subscribeMotion = (onChange: () => void) => {
  const media = window.matchMedia(REDUCED_MOTION);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

/** Owns the playhead. Starts playing at once, unless the user prefers reduced motion. */
export function ReplayBar({
  timeline,
  labels,
  onReplay,
}: {
  readonly timeline: ReplayTimeline;
  readonly labels: MemoryMapLabels;
  /** Null when the bar goes away. */
  readonly onReplay: (replay: Replay | null) => void;
}) {
  const reducedMotion = useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
  );
  const [position, setPosition] = useState(reducedMotion ? 1 : 0);
  const [playing, setPlaying] = useState(!reducedMotion);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const running = playing && !reducedMotion;

  const advance = useEffectEvent((elapsed: number) => {
    const next = Math.min(1, position + (elapsed * speed) / REPLAY_MS);
    setPosition(next);
    if (next >= 1) setPlaying(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests animation frames only while the replay plays
  useEffect(() => {
    if (!running) return;
    let previous = performance.now();
    let frame = requestAnimationFrame(function tick(now) {
      advance(Math.max(0, now - previous));
      previous = now;
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [running]);

  const report = useEffectEvent(onReplay);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the imperative WebGL scene to the playhead
  useEffect(() => report({ timeline, position }), [position, timeline]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns the imperative WebGL scene to the present on unmount
  useEffect(() => () => report(null), []);

  const at = timeline.clock.timeAt(position);
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(at);
  return (
    <div className="vm-replay">
      {reducedMotion ? null : (
        <button
          type="button"
          className="vm-map-zoom-button"
          aria-label={running ? labels.pause : labels.play}
          onClick={() => {
            if (!running && position >= 1) setPosition(0);
            setPlaying(!running);
          }}
        >
          <svg aria-hidden viewBox="0 0 16 16">
            <path d={running ? "M5.5 3.5v9M10.5 3.5v9" : "M5 3v10l8-5z"} />
          </svg>
        </button>
      )}
      <time className="vm-replay-date" dateTime={new Date(at).toISOString()}>
        {date}
      </time>
      <input
        type="range"
        className="vm-replay-scrubber"
        min={0}
        max={STEPS}
        value={Math.round(position * STEPS)}
        aria-label={labels.scrubber}
        aria-valuetext={date}
        onChange={(event) => {
          setPlaying(false);
          setPosition(Number(event.currentTarget.value) / STEPS);
        }}
      />
      <span className="vm-replay-count">{labels.activeMemories(activeCountAt(timeline, at))}</span>
      {reducedMotion ? null : (
        <div className="vm-segmented" role="group" aria-label={labels.speed}>
          {SPEEDS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={speed === option}
              onClick={() => setSpeed(option)}
            >
              {`${option}×`}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
