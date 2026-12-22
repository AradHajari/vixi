import type { GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import { SELF_ENTITY_ID } from "../../core/schema.ts";

export type MapLevel = "macro" | "meso" | "micro";

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Pixels per graph unit at which the map switches to Meso and Micro. */
export const LEVEL_THRESHOLDS = { meso: 0.45, micro: 1.6 } as const;
export const HYSTERESIS = 0.85;
export const MEMORY_SPACING = 7;
/** Smallest graph-space span the camera frames, so a handful of memories opens large and legible. */
export const MIN_EXTENT = 240;
export const GOLDEN_ANGLE = (137.508 * Math.PI) / 180;

const LEVELS: ReadonlyArray<MapLevel> = ["macro", "meso", "micro"];
const BOUNDARIES = [LEVEL_THRESHOLDS.meso, LEVEL_THRESHOLDS.micro];

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** A boundary below the current level holds until the scale drops under `HYSTERESIS ×` it. */
export const levelFor = (pxScale: number, previous: MapLevel): MapLevel => {
  const current = LEVELS.indexOf(previous);
  const index = BOUNDARIES.filter((boundary, i) =>
    i < current ? pxScale >= boundary * HYSTERESIS : pxScale >= boundary,
  ).length;
  return LEVELS[index] ?? "macro";
};

/** Continuous 0..1 blend factors; each starts where its level can first be left (the hysteresis floor). */
export const zoomBlend = (pxScale: number) => ({
  meso: smoothstep(LEVEL_THRESHOLDS.meso * HYSTERESIS, LEVEL_THRESHOLDS.meso * 1.6, pxScale),
  micro: smoothstep(LEVEL_THRESHOLDS.micro * HYSTERESIS, LEVEL_THRESHOLDS.micro * 1.5, pxScale),
});

export const phyllotaxis = (k: number, c: number): Point => {
  const r = c * Math.sqrt(k);
  const theta = k * GOLDEN_ANGLE;
  return { x: r * Math.cos(theta), y: r * Math.sin(theta) };
};

export const weightedCentroid = (
  points: ReadonlyArray<Point & { readonly w: number }>,
): Point | null => {
  let total = 0;
  let x = 0;
  let y = 0;
  for (const point of points) {
    total += point.w;
    x += point.x * point.w;
    y += point.y * point.w;
  }
  if (points.length === 0) return null;
  if (total <= 0) {
    return {
      x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
      y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
    };
  }
  return { x: x / total, y: y / total };
};

export const entitySize = (mass: number) => clamp(5 + 3.5 * Math.sqrt(Math.max(0, mass)), 5, 24);
export const memorySize = (weight: number) => 1.4 + 3 * clamp(weight, 0, 1);

export const entityPositions = (graph: GraphSnapshot): Map<string, Point> => {
  const positions = new Map<string, Point>();
  for (const entity of graph.entities) {
    if (entity.x !== null && entity.y !== null)
      positions.set(entity.id, { x: entity.x, y: entity.y });
  }
  return positions;
};

/** Active first, so retired memories in a history snapshot never shift the ones on the map today. */
const byStanding = (a: GraphMemory, b: GraphMemory) =>
  Number(b.state === "active") - Number(a.state === "active") ||
  b.weight - a.weight ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Spiral index at which memories clear their entity's disc. */
const spiralStart = (mass: number, spacing: number) =>
  Math.ceil(((entitySize(mass) + spacing) / spacing) ** 2);

/**
 * Neuron positions. A single-entity memory sits on a phyllotaxis spiral around its entity (heavier
 * ones closer, starting just outside the entity disc); a multi-entity memory sits at the
 * mass-weighted centroid of its entities, spiralling out when several share the same entity set.
 * Memories that mention nothing placed gather below the map.
 */
export const placeMemories = (
  graph: GraphSnapshot,
  positions: ReadonlyMap<string, Point> = entityPositions(graph),
  spacing = MEMORY_SPACING,
): Map<string, Point> => {
  const mass = new Map(graph.entities.map((entity) => [entity.id, entity.mass]));
  const groups = new Map<string, { center: Point; start: number; members: GraphMemory[] }>();
  for (const memory of graph.memories) {
    const linked = memory.entityIds.filter((id) => positions.has(id));
    // "self" is on nearly every first-person memory; letting it pull them would pile them all on it.
    const others = linked.filter((id) => id !== SELF_ENTITY_ID);
    const placed = [...new Set(others.length > 0 ? others : linked)].sort();
    const key = placed.join("|");
    let group = groups.get(key);
    if (!group) {
      const [only] = placed;
      if (only === undefined) {
        group = { center: looseCenter(positions), start: 0, members: [] };
      } else if (placed.length === 1) {
        const start = spiralStart(mass.get(only) ?? 0, spacing);
        group = { center: positions.get(only)!, start, members: [] };
      } else {
        const center = weightedCentroid(
          placed.map((id) => ({ ...positions.get(id)!, w: Math.max(mass.get(id) ?? 0, 0.1) })),
        )!;
        group = { center, start: 0, members: [] };
      }
      groups.set(key, group);
    }
    group.members.push(memory);
  }
  const result = new Map<string, Point>();
  for (const group of groups.values()) {
    group.members.sort(byStanding);
    group.members.forEach((memory, index) => {
      const offset = phyllotaxis(group.start + index, spacing);
      result.set(memory.id, { x: group.center.x + offset.x, y: group.center.y + offset.y });
    });
  }
  return result;
};

/** Moves out in coarse steps, so memories about nothing in particular hold still as the map grows. */
const looseCenter = (positions: ReadonlyMap<string, Point>): Point => {
  if (positions.size === 0) return { x: 0, y: 0 };
  let lowest = Number.POSITIVE_INFINITY;
  for (const point of positions.values()) lowest = Math.min(lowest, point.y);
  return { x: 0, y: (Math.floor(lowest / MIN_EXTENT) - 0.25) * MIN_EXTENT };
};

/** Space each entity needs so its own memories do not spill onto its neighbors. */
export const entityFootprints = (graph: GraphSnapshot): Map<string, number> => {
  const solo = new Map<string, number>();
  for (const memory of graph.memories) {
    const others = new Set(memory.entityIds.filter((id) => id !== SELF_ENTITY_ID));
    if (others.size > 1) continue;
    const [only = memory.entityIds[0]] = others;
    if (only !== undefined) solo.set(only, (solo.get(only) ?? 0) + 1);
  }
  return new Map(
    graph.entities.map((entity) => {
      const count = solo.get(entity.id) ?? 0;
      const spiral = Math.sqrt(spiralStart(entity.mass, MEMORY_SPACING) + count) * MEMORY_SPACING;
      return [entity.id, clamp(spiral, 24, 110)];
    }),
  );
};

export interface Bounds {
  readonly x: readonly [number, number];
  readonly y: readonly [number, number];
}

export const boundsOf = (points: Iterable<Point>): Bounds | null => {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return minX <= maxX ? { x: [minX, maxX], y: [minY, maxY] } : null;
};

/** The square the camera frames at rest: the content plus padding, never under `MIN_EXTENT` wide. */
export const frameOf = (
  bounds: Bounds | null,
  padding = 36,
): { readonly center: Point; readonly span: number } => {
  if (!bounds) return { center: { x: 0, y: 0 }, span: MIN_EXTENT };
  const [minX, maxX] = bounds.x;
  const [minY, maxY] = bounds.y;
  return {
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    span: Math.max(MIN_EXTENT, maxX - minX + 2 * padding, maxY - minY + 2 * padding),
  };
};

/** Smallest radius, in pixels, at which a node still reads as a dot. */
const MIN_ENTITY_PX = 3;
/** Recalled and selected memories stay at least this visible at every zoom. */
export const FORCED_VISIBILITY = 0.7;
/** Replay shows each memory arrive even at Overview, where they are otherwise hidden. */
export const REPLAY_VISIBILITY = 0.35;

export interface Zoom {
  /** Pixels per graph unit. */
  readonly px: number;
  readonly meso: number;
  readonly micro: number;
}

export const zoomAt = (px: number): Zoom => ({ px, ...zoomBlend(px) });

/** Radius in graph units, and opacity: every entity shows at every zoom, dimmed behind its memories. */
export const entityAppearance = (mass: number, { px, meso, micro }: Zoom) => ({
  size: Math.max(entitySize(mass), MIN_ENTITY_PX / px),
  alpha: (0.75 + 0.25 * meso) * (1 - 0.3 * micro),
});

/** Nothing at Overview, one-pixel dust at Meso, a full neuron at Micro; `floor` lifts all three. */
export const memoryAppearance = (weight: number, { px, meso, micro }: Zoom, floor = 0) => {
  const visibility = Math.max(micro, floor);
  const dust = 0.75 / px;
  const neuron = (0.35 + 0.6 * clamp(weight, 0, 1)) * Math.min(1, visibility * 1.4);
  return {
    visibility,
    size: Math.max(dust + (memorySize(weight) - dust) * visibility, (6 * floor) / px),
    alpha: Math.max(neuron, 0.4 * meso * (1 - visibility)),
  };
};

/** 0.16 at Overview, 0.10 at Meso, 0.04 at Micro. */
export const haloAlpha = ({ meso, micro }: Zoom) => 0.16 - 0.06 * meso - 0.06 * micro;

/**
 * Bi-temporal visibility. Now: active and still valid. At a past `asOf`: valid then, and not yet
 * archived.
 */
export const validAt = (
  memory: Pick<GraphMemory, "validFrom" | "validTo" | "state" | "retractedAt">,
  asOf: number | null,
  now: number,
) => {
  if (asOf === null) {
    return memory.state === "active" && (memory.validTo === null || memory.validTo > now);
  }
  if (memory.validFrom > asOf || (memory.validTo !== null && memory.validTo <= asOf)) return false;
  return memory.state !== "archived" || (memory.retractedAt !== null && memory.retractedAt > asOf);
};

/** Insertion-ordered set capped at `capacity`; `touch` returns the keys it evicted. */
export class Lru<K> {
  readonly #keys = new Set<K>();
  readonly capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
  }

  get size() {
    return this.#keys.size;
  }

  has(key: K) {
    return this.#keys.has(key);
  }

  delete(key: K) {
    return this.#keys.delete(key);
  }

  keys() {
    return this.#keys.values();
  }

  touch(key: K): K[] {
    this.#keys.delete(key);
    this.#keys.add(key);
    const evicted: K[] = [];
    for (const oldest of this.#keys) {
      if (this.#keys.size <= this.capacity) break;
      this.#keys.delete(oldest);
      evicted.push(oldest);
    }
    return evicted;
  }
}

const parseHex = (hex: string): [number, number, number] | null => {
  const raw = hex.trim().replace(/^#/, "");
  const full =
    raw.length === 3 || raw.length === 4
      ? Array.from(raw.slice(0, 3), (char) => char + char).join("")
      : raw.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
};

const toHex = (channels: ReadonlyArray<number>) =>
  `#${channels
    .map((c) =>
      Math.round(clamp(c, 0, 255))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

/** `#rrggbbaa`, which sigma's WebGL color parser understands. */
const alphaCache = new Map<string, string>();

/** Called from sigma reducers for every node on each refresh, so results are memoized (≤ colors × 256). */
export const withAlpha = (hex: string, alpha: number) => {
  const byte = Math.round(clamp(alpha, 0, 1) * 255);
  const key = `${hex}|${byte}`;
  let color = alphaCache.get(key);
  if (color === undefined) {
    color = toHex([...(parseHex(hex) ?? [128, 128, 128]), byte]);
    alphaCache.set(key, color);
  }
  return color;
};

const glAlphaCache = new Map<string, string>();

/**
 * `withAlpha` premultiplied, for sigma reducer colors only: sigma blends with
 * (ONE, ONE_MINUS_SRC_ALPHA) but its shaders emit straight alpha, so translucent
 * nodes and edges otherwise render over-bright (amber turns yellow on light themes).
 */
export const glColor = (hex: string, alpha: number) => {
  const byte = Math.round(clamp(alpha, 0, 1) * 255);
  const key = `${hex}|${byte}`;
  let color = glAlphaCache.get(key);
  if (color === undefined) {
    const rgb = parseHex(hex) ?? [128, 128, 128];
    color = toHex([...rgb.map((channel) => Math.round((channel * byte) / 255)), byte]);
    glAlphaCache.set(key, color);
  }
  return color;
};

export const mixHex = (a: string, b: string, t: number) => {
  const x = parseHex(a) ?? [128, 128, 128];
  const y = parseHex(b) ?? [128, 128, 128];
  return toHex(x.map((channel, i) => channel + (y[i]! - channel) * t));
};
