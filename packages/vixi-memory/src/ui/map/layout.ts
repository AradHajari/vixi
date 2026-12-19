import type { GraphDomain, GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import { SELF_ENTITY_ID } from "../../core/schema.ts";

export type MapLevel = "macro" | "meso" | "micro";

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Graph-space radius of the domain hub ring; every other size is relative to it. */
export const HUB_RING_RADIUS = 1000;
export const HUB_SIZE = 70;
/** Pixels per graph unit at which the map switches to Meso and Micro. */
export const LEVEL_THRESHOLDS = { meso: 0.45, micro: 1.6 } as const;
export const HYSTERESIS = 0.85;
export const MEMORY_SPACING = 7;
/** Entities closer than this to their hub would sit under its disc. */
export const HUB_CLEARANCE = 190;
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

/** `GraphDomain.angle` is in degrees, counter-clockwise from the positive x axis. */
export const domainHubPositions = (
  domains: ReadonlyArray<GraphDomain>,
  radius = HUB_RING_RADIUS,
): Map<string, Point> =>
  new Map(
    domains.map((domain) => {
      const angle = (domain.angle * Math.PI) / 180;
      return [domain.id, { x: radius * Math.cos(angle), y: radius * Math.sin(angle) }];
    }),
  );

export const entitySize = (mass: number) => clamp(5 + 3.5 * Math.sqrt(Math.max(0, mass)), 5, 24);
export const memorySize = (weight: number) => 1.4 + 3 * clamp(weight, 0, 1);

/** Domain of every entity and memory (a memory takes its first entity's domain, preferring entities other than self, as `placeMemories` does). */
export const domainIndex = (graph: GraphSnapshot): Map<string, string> => {
  const domains = new Map<string, string>();
  for (const entity of graph.entities) {
    if (entity.domainId) domains.set(entity.id, entity.domainId);
  }
  for (const memory of graph.memories) {
    const ordered = memory.entityIds.toSorted(
      (a, b) => Number(a === SELF_ENTITY_ID) - Number(b === SELF_ENTITY_ID),
    );
    const domain = ordered.map((id) => domains.get(id)).find(Boolean);
    if (domain) domains.set(memory.id, domain);
  }
  return domains;
};

export interface Highway {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly weight: number;
  readonly count: number;
}

export const highwayId = (a: string, b: string) => `hw:${a}|${b}`;

/** Sum of link weights between each unordered pair of distinct domains. */
export const aggregateHighways = (
  graph: GraphSnapshot,
  domains: ReadonlyMap<string, string> = domainIndex(graph),
): ReadonlyArray<Highway> => {
  const totals = new Map<string, { from: string; to: string; weight: number; count: number }>();
  for (const link of graph.links) {
    const a = domains.get(link.from);
    const b = domains.get(link.to);
    if (!a || !b || a === b) continue;
    const [from, to] = a < b ? [a, b] : [b, a];
    const id = highwayId(from, to);
    const total = totals.get(id) ?? { from, to, weight: 0, count: 0 };
    total.weight += link.weight;
    total.count += 1;
    totals.set(id, total);
  }
  return [...totals].map(([id, total]) => ({ id, ...total }));
};

export const entityPositions = (graph: GraphSnapshot): Map<string, Point> => {
  const positions = new Map<string, Point>();
  for (const entity of graph.entities) {
    if (entity.x !== null && entity.y !== null)
      positions.set(entity.id, { x: entity.x, y: entity.y });
  }
  return positions;
};

const byWeight = (a: GraphMemory, b: GraphMemory) =>
  b.weight - a.weight || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Tier-2 neuron positions. A single-entity memory sits on a phyllotaxis spiral around its entity
 * (heavier ones closer, starting just outside the entity disc); a multi-entity memory sits at the
 * mass-weighted centroid of its entities, spiralling out when several share the same entity set.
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
    const placed = others.length > 0 ? others : linked;
    const key = [...new Set(placed)].sort().join("|");
    let group = groups.get(key);
    if (!group) {
      const [only] = placed;
      if (placed.length === 0) {
        group = { center: { x: 0, y: 0 }, start: 0, members: [] };
      } else if (key === only) {
        const center = positions.get(only)!;
        const clearance = entitySize(mass.get(only) ?? 0) + spacing;
        group = { center, start: Math.ceil((clearance / spacing) ** 2), members: [] };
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
    group.members.sort(byWeight);
    group.members.forEach((memory, index) => {
      const offset = phyllotaxis(group.start + index, spacing);
      result.set(memory.id, { x: group.center.x + offset.x, y: group.center.y + offset.y });
    });
  }
  return result;
};

/** Bi-temporal visibility: valid at `asOf`, or currently valid when `asOf` is null. */
export const validAt = (
  memory: Pick<GraphMemory, "validFrom" | "validTo">,
  asOf: number | null,
  now: number,
) => {
  if (asOf === null) return memory.validTo === null || memory.validTo > now;
  return memory.validFrom <= asOf && (memory.validTo === null || memory.validTo > asOf);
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

/** Pushes `point` radially out of the hub's disc, keeping its angle (or a stable one if centered). */
export const clearOfHub = (point: Point, hub: Point, min = HUB_CLEARANCE, seed = 0): Point => {
  const dx = point.x - hub.x;
  const dy = point.y - hub.y;
  const distance = Math.hypot(dx, dy);
  if (distance >= min) return point;
  const angle = distance < 1e-6 ? seed * GOLDEN_ANGLE : Math.atan2(dy, dx);
  return { x: hub.x + Math.cos(angle) * min, y: hub.y + Math.sin(angle) * min };
};
