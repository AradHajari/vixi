import type { GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import { clamp, smoothstep } from "./layout.ts";

/** Playback time at 1×. */
export const REPLAY_MS = 24_000;
const BIRTH_MS = 350;
const FADE_MS = 500;
const SLIDE_MS = 700;

/** `at` fields are epoch ms; `from` and `until` are playhead positions in [0, 1]. */
export interface Lifespan {
  readonly bornAt: number;
  readonly diedAt: number | null;
  readonly from: number;
  readonly until: number | null;
  /** The insight a compressed memory slides into. */
  readonly into: string | null;
}

export interface ReplayTimeline {
  readonly start: number;
  readonly end: number;
  readonly memories: ReadonlyMap<string, Lifespan>;
  readonly entities: ReadonlyMap<string, Lifespan>;
  /** Sorted birth and death times of memories, for counting. */
  readonly births: ReadonlyArray<number>;
  readonly deaths: ReadonlyArray<number>;
  readonly clock: ReplayClock;
}

export interface ReplayClock {
  /** Epoch ms → playhead position. */
  readonly positionAt: (at: number) => number;
  /** Playhead position → epoch ms. */
  readonly timeAt: (position: number) => number;
}

const ascending = (a: number, b: number) => a - b;

/** How many of `sorted` are ≤ `value`. */
const countUpTo = (sorted: ReadonlyArray<number>, value: number) => {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! <= value) low = middle + 1;
    else high = middle;
  }
  return low;
};

const interpolate = (xs: ReadonlyArray<number>, ys: ReadonlyArray<number>, x: number) => {
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs.at(-1)!) return ys.at(-1)!;
  const i = countUpTo(xs, x);
  const x0 = xs[i - 1]!;
  const y0 = ys[i - 1]!;
  return y0 + ((x - x0) / (xs[i]! - x0)) * (ys[i]! - y0);
};

/**
 * Half calendar time, half event rank: a quiet year passes in a moment and a busy afternoon gets
 * room, while the date still moves forward at a readable pace.
 */
export const hybridClock = (
  times: ReadonlyArray<number>,
  start: number,
  end: number,
): ReplayClock => {
  const knots = [...new Set([start, ...times.map((at) => clamp(at, start, end)), end])].sort(
    ascending,
  );
  if (knots.length < 2) return { positionAt: () => 1, timeAt: () => end };
  const positions = knots.map(
    (at, rank) => 0.5 * ((at - start) / (end - start)) + 0.5 * (rank / (knots.length - 1)),
  );
  return {
    positionAt: (at) => interpolate(knots, positions, at),
    timeAt: (position) => interpolate(positions, knots, position),
  };
};

/** When a memory left the active set, as far as its row says; `end` when it does not. */
const deathOf = (
  memory: GraphMemory,
  bornAt: number,
  end: number,
  rows: ReadonlyMap<string, GraphMemory>,
): number | null => {
  const expired = memory.validTo !== null && memory.validTo <= end ? memory.validTo : null;
  if (memory.state === "active") return expired;
  const into = memory.compressedInto === null ? undefined : rows.get(memory.compressedInto);
  const known = [memory.retractedAt, expired].filter((at) => at !== null);
  const at = known.length > 0 ? Math.min(...known) : (into?.validFrom ?? end);
  return clamp(at, bornAt, end);
};

/**
 * Life spans from the materialized rows of a history snapshot. Never from the op log, so an erased
 * memory, which has no row, cannot reappear.
 */
export const buildTimeline = (graph: GraphSnapshot, now: number): ReplayTimeline | null => {
  const [first] = graph.memories;
  if (first === undefined) return null;
  const rows = new Map(graph.memories.map((memory) => [memory.id, memory]));
  let start = now;
  for (const memory of graph.memories) start = Math.min(start, memory.validFrom);
  const end = Math.max(now, start + 1);

  const spans = new Map<string, { bornAt: number; diedAt: number | null; into: string | null }>();
  const mentions = new Map<string, Array<{ bornAt: number; diedAt: number | null }>>();
  for (const memory of graph.memories) {
    const bornAt = Math.min(memory.validFrom, end);
    const into = memory.compressedInto !== null && rows.has(memory.compressedInto);
    const span = {
      bornAt,
      diedAt: deathOf(memory, bornAt, end, rows),
      into: into && memory.state !== "active" ? memory.compressedInto : null,
    };
    spans.set(memory.id, span);
    for (const id of memory.entityIds) {
      const list = mentions.get(id);
      if (list) list.push(span);
      else mentions.set(id, [span]);
    }
  }
  const linked = new Set(graph.links.flatMap((link) => [link.from, link.to]));
  const entitySpans = graph.entities.map((entity) => {
    const list = mentions.get(entity.id) ?? [];
    const alive = list.length === 0 || linked.has(entity.id) || list.some((s) => s.diedAt === null);
    return [
      entity.id,
      {
        bornAt:
          list.length > 0
            ? list.reduce((min, span) => Math.min(min, span.bornAt), end)
            : clamp(entity.createdAt, start, end),
        diedAt: alive ? null : list.reduce((max, span) => Math.max(max, span.diedAt ?? end), start),
        into: null,
      },
    ] as const;
  });

  const births = [...spans.values()].map((span) => span.bornAt).sort(ascending);
  const deaths = [...spans.values()].flatMap((span) => span.diedAt ?? []).sort(ascending);
  const clock = hybridClock([...births, ...deaths], start, end);
  const place = (span: { bornAt: number; diedAt: number | null; into: string | null }) => ({
    ...span,
    from: clock.positionAt(span.bornAt),
    until: span.diedAt === null ? null : clock.positionAt(span.diedAt),
  });
  return {
    start,
    end,
    memories: new Map([...spans].map(([id, span]) => [id, place(span)])),
    entities: new Map(entitySpans.map(([id, span]) => [id, place(span)])),
    births,
    deaths,
    clock,
  };
};

/** Memories active at `at`: born by then and not yet gone. */
export const activeCountAt = (
  timeline: Pick<ReplayTimeline, "births" | "deaths">,
  at: number,
): number => countUpTo(timeline.births, at) - countUpTo(timeline.deaths, at);

export interface ReplayPose {
  readonly scale: number;
  readonly alpha: number;
  /** 0..1 along the way to the insight in `into`. */
  readonly slide: number;
}

/** A moment in the history, as the map draws it. */
export interface Replay {
  readonly timeline: ReplayTimeline;
  readonly position: number;
}

/** How a node looks at playhead `position`; null before its birth and after its exit. */
export const poseAt = (span: Lifespan, position: number): ReplayPose | null => {
  if (position < span.from) return null;
  // The first and last frames are stills: what existed first, and the map as it is now.
  const still = span.from === 0 || position >= 1;
  const age = still ? BIRTH_MS : (position - span.from) * REPLAY_MS;
  const scale = smoothstep(0, BIRTH_MS, age);
  if (span.until === null || position < span.until) return { scale, alpha: 1, slide: 0 };
  if (position >= 1) return null;
  const gone = (position - span.until) * REPLAY_MS;
  const duration = span.into === null ? FADE_MS : SLIDE_MS;
  if (gone >= duration) return null;
  const progress = smoothstep(0, duration, gone);
  return span.into === null
    ? { scale, alpha: 1 - progress, slide: 0 }
    : { scale: scale * (1 - 0.6 * progress), alpha: 1 - 0.7 * progress, slide: progress };
};
