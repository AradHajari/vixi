// @ts-expect-error -- the package ships no types for its single-step entry point
import iterateModule from "graphology-layout-forceatlas2/iterate.js";

import { interop } from "./interop.ts";
import { GOLDEN_ANGLE, phyllotaxis, type Point, weightedCentroid } from "./layout.ts";

export interface ArrangeNode {
  readonly id: string;
  readonly mass: number;
  /** Clearance kept from other nodes, in graph units. */
  readonly radius: number;
}

export interface ArrangeInput {
  readonly nodes: ReadonlyArray<ArrangeNode>;
  readonly edges: ReadonlyArray<{
    readonly a: string;
    readonly b: string;
    readonly weight: number;
  }>;
  /** Settled nodes. They never move. */
  readonly placed: ReadonlyMap<string, Point>;
}

/** ForceAtlas2 settles unit-weight pairs about 6 units apart; the map wants about 50. */
const SCALE = 8;
const SETTINGS = {
  linLogMode: false,
  outboundAttractionDistribution: false,
  adjustSizes: false,
  edgeWeightInfluence: 1,
  scalingRatio: 10,
  strongGravityMode: false,
  gravity: 0.05,
  slowDown: 1,
  barnesHutOptimize: false,
  barnesHutTheta: 0.5,
};
const NODE_FIELDS = 10;
const EDGE_FIELDS = 3;
const BARNES_HUT_ORDER = 800;
/** Settled nodes near an arrival push on it; the rest of a large map cannot, so they are left out. */
const MAX_SETTLED_AROUND = 300;
const COLLISION_PASSES = 40;
/** Share of a group's enclosing circle that its nodes' clearances fill. */
const DENSITY = 0.3;
/** Directions tried when setting a loose group down outside the map. */
const LANDING_ANGLES = 24;

const iterate = interop(
  iterateModule as {
    readonly default: (
      settings: typeof SETTINGS,
      nodes: Float32Array,
      edges: Float32Array,
    ) => unknown;
  },
);

type Edge = ArrangeInput["edges"][number];

const compareNodes = (a: ArrangeNode, b: ArrangeNode) =>
  b.mass - a.mass || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const adjacency = (edges: ReadonlyArray<Edge>, known: ReadonlyMap<string, ArrangeNode>) => {
  const neighbors = new Map<string, Array<{ id: string; w: number }>>();
  const add = (from: string, to: string, w: number) => {
    const list = neighbors.get(from);
    if (list) list.push({ id: to, w });
    else neighbors.set(from, [{ id: to, w }]);
  };
  for (const edge of edges) {
    if (!known.has(edge.a) || !known.has(edge.b)) continue;
    add(edge.a, edge.b, edge.weight);
    add(edge.b, edge.a, edge.weight);
  }
  return neighbors;
};

/** One ForceAtlas2 run over `ids`; only `free` ones move. Yields between iterations. */
function* relax(
  ids: ReadonlyArray<string>,
  free: ReadonlySet<string>,
  edges: ReadonlyArray<Edge>,
  positions: Map<string, Point>,
): Generator<void> {
  const index = new Map(ids.map((id, i) => [id, i * NODE_FIELDS]));
  const nodes = new Float32Array(ids.length * NODE_FIELDS);
  for (const [id, at] of index) {
    const point = positions.get(id)!;
    nodes[at] = point.x / SCALE;
    nodes[at + 1] = point.y / SCALE;
    nodes[at + 6] = 1;
    nodes[at + 7] = 1;
    nodes[at + 8] = 1;
    nodes[at + 9] = free.has(id) ? 0 : 1;
  }
  const used = edges.filter((edge) => index.has(edge.a) && index.has(edge.b));
  const matrix = new Float32Array(used.length * EDGE_FIELDS);
  used.forEach((edge, i) => {
    const a = index.get(edge.a)!;
    const b = index.get(edge.b)!;
    // Without a floor, a tie between two fading memories would let its ends drift out of sight.
    const weight = Math.min(3, 0.5 + edge.weight);
    nodes[a + 6]! += weight;
    nodes[b + 6]! += weight;
    matrix.set([a, b, weight], i * EDGE_FIELDS);
  });
  const settings = {
    ...SETTINGS,
    slowDown: 1 + Math.log(ids.length),
    barnesHutOptimize: ids.length > BARNES_HUT_ORDER,
  };
  const iterations = ids.length <= 100 ? 300 : ids.length <= 500 ? 200 : 100;
  for (let i = 0; i < iterations; i += 1) {
    iterate(settings, nodes, matrix);
    yield;
  }
  for (const id of free) {
    const at = index.get(id)!;
    positions.set(id, { x: nodes[at]! * SCALE, y: nodes[at + 1]! * SCALE });
  }
}

/** Pushes `free` nodes out of everything they overlap, settled nodes included. */
function* separate(
  free: ReadonlyArray<string>,
  positions: Map<string, Point>,
  radius: (id: string) => number,
): Generator<void> {
  const movable = new Set(free);
  let largest = 0;
  for (const id of positions.keys()) largest = Math.max(largest, radius(id));
  const cell = Math.max(1, largest * 2);
  const key = (x: number, y: number) => `${Math.floor(x / cell)}|${Math.floor(y / cell)}`;
  for (let pass = 0; pass < COLLISION_PASSES; pass += 1) {
    const grid = new Map<string, string[]>();
    for (const [id, point] of positions) {
      const bucket = grid.get(key(point.x, point.y));
      if (bucket) bucket.push(id);
      else grid.set(key(point.x, point.y), [id]);
    }
    let moved = false;
    free.forEach((id, order) => {
      const start = positions.get(id)!;
      for (let i = -1; i <= 1; i += 1) {
        for (let j = -1; j <= 1; j += 1) {
          for (const other of grid.get(key(start.x + i * cell, start.y + j * cell)) ?? []) {
            if (other === id) continue;
            const a = positions.get(id)!;
            const b = positions.get(other)!;
            const distance = Math.hypot(a.x - b.x, a.y - b.y);
            const overlap = radius(id) + radius(other) - distance;
            if (overlap <= 0.5) continue;
            moved = true;
            const angle =
              distance < 1e-3 ? (order + 1) * GOLDEN_ANGLE : Math.atan2(a.y - b.y, a.x - b.x);
            const both = movable.has(other);
            const push = both ? overlap / 2 : overlap;
            const dx = Math.cos(angle) * push;
            const dy = Math.sin(angle) * push;
            positions.set(id, { x: a.x + dx, y: a.y + dy });
            if (both) positions.set(other, { x: b.x - dx, y: b.y - dy });
          }
        }
      }
    });
    yield;
    if (!moved) return;
  }
}

const circleAround = (
  ids: ReadonlyArray<string>,
  positions: ReadonlyMap<string, Point>,
  radius: (id: string) => number,
) => {
  const center = weightedCentroid(ids.map((id) => ({ ...positions.get(id)!, w: 1 })))!;
  let reach = 0;
  for (const id of ids) {
    const point = positions.get(id)!;
    reach = Math.max(reach, Math.hypot(point.x - center.x, point.y - center.y) + radius(id));
  }
  return { center, reach };
};

const rimOf = (positions: ReadonlyMap<string, Point>, radius: (id: string) => number) => {
  const { center } = circleAround([...positions.keys()], positions, radius);
  const directions = Array.from({ length: LANDING_ANGLES }, (_, k) => {
    const x = Math.cos(k * GOLDEN_ANGLE);
    const y = Math.sin(k * GOLDEN_ANGLE);
    let distance = 0;
    for (const [id, point] of positions) {
      const along = (point.x - center.x) * x + (point.y - center.y) * y;
      distance = Math.max(distance, along + radius(id));
    }
    return { x, y, distance };
  });
  return { center, directions };
};

/** The free spot nearest the middle of the map, outside its rim and clear of earlier landings. */
const landingSpot = (
  rim: ReturnType<typeof rimOf>,
  landed: ReadonlyArray<{ x: number; y: number; reach: number }>,
  reach: number,
): Point => {
  for (let ring = 0; ; ring += 1) {
    let best: (Point & { distance: number }) | null = null;
    for (const direction of rim.directions) {
      const distance = direction.distance + reach * (1 + ring);
      const x = rim.center.x + direction.x * distance;
      const y = rim.center.y + direction.y * distance;
      if (best && best.distance <= distance) continue;
      if (landed.some((disc) => Math.hypot(disc.x - x, disc.y - y) < disc.reach + reach)) continue;
      best = { x, y, distance };
    }
    if (best) return { x: best.x, y: best.y };
  }
};

/** ForceAtlas2 finds the shape but spreads with node count; this sets the size. */
const tighten = (
  ids: ReadonlyArray<string>,
  positions: Map<string, Point>,
  radius: (id: string) => number,
) => {
  const { center, reach } = circleAround(ids, positions, radius);
  const filled = ids.reduce((sum, id) => sum + radius(id) ** 2, 0);
  const scale = Math.min(1, Math.sqrt(filled / DENSITY) / reach);
  for (const id of ids) {
    const point = positions.get(id)!;
    positions.set(id, {
      x: center.x + (point.x - center.x) * scale,
      y: center.y + (point.y - center.y) * scale,
    });
  }
};

/**
 * Places every node missing from `placed`, deterministically, without touching the placed ones.
 * An arrival connected to the map starts at the weighted centroid of its placed neighbors and
 * settles there; a group of arrivals with no tie to the map is arranged on its own and set down
 * just outside its boundary. A generator, so a large map can be arranged across frames.
 */
export function* arrange(input: ArrangeInput): Generator<void, Map<string, Point>> {
  const nodes = new Map(input.nodes.map((node) => [node.id, node]));
  const radius = (id: string) => nodes.get(id)?.radius ?? 24;
  const positions = new Map<string, Point>();
  for (const [id, point] of input.placed) if (nodes.has(id)) positions.set(id, point);
  const edges = input.edges.filter((edge) => nodes.has(edge.a) && nodes.has(edge.b));
  const neighbors = adjacency(edges, nodes);
  const arrivals = [...nodes.values()].filter((node) => !positions.has(node.id)).sort(compareNodes);
  if (arrivals.length === 0) return positions;

  // Attached arrivals, nearest to the settled map first.
  const attached: string[] = [];
  const visited = new Set<string>();
  let frontier = arrivals.filter((node) =>
    neighbors.get(node.id)?.some((next) => positions.has(next.id)),
  );
  while (frontier.length > 0) {
    for (const node of frontier) {
      const around = (neighbors.get(node.id) ?? []).flatMap((next) => {
        const point = positions.get(next.id);
        return point ? [{ ...point, w: next.w }] : [];
      });
      const center = weightedCentroid(around)!;
      const offset = phyllotaxis(attached.length + 1, radius(node.id));
      const reach = Math.hypot(offset.x, offset.y);
      const step = Math.min(1, (radius(node.id) * 2) / reach);
      positions.set(node.id, { x: center.x + offset.x * step, y: center.y + offset.y * step });
      visited.add(node.id);
      attached.push(node.id);
    }
    const next = new Set(
      frontier.flatMap((node) => (neighbors.get(node.id) ?? []).map((edge) => edge.id)),
    );
    frontier = arrivals.filter((node) => next.has(node.id) && !visited.has(node.id));
  }
  if (attached.length > 0) {
    const free = new Set(attached);
    const { center } = circleAround(attached, positions, radius);
    const direct = new Set(attached.flatMap((id) => (neighbors.get(id) ?? []).map((n) => n.id)));
    const settled = [...positions.keys()]
      .filter((id) => !free.has(id))
      .map((id) => {
        const point = positions.get(id)!;
        const distance = Math.hypot(point.x - center.x, point.y - center.y);
        return { id, rank: direct.has(id) ? -1 : distance };
      })
      .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
      .slice(0, Math.max(MAX_SETTLED_AROUND, direct.size))
      .map((entry) => entry.id);
    yield* relax([...attached, ...settled], free, edges, positions);
    // A crowded map repels an arrival far past the neighbors it belongs with; bring it back.
    for (const id of attached) {
      const around = (neighbors.get(id) ?? []).map((n) => ({ ...positions.get(n.id)!, w: n.w }));
      const home = weightedCentroid(around)!;
      const point = positions.get(id)!;
      const distance = Math.hypot(point.x - home.x, point.y - home.y);
      const scale = Math.min(1, (radius(id) * 3) / Math.max(distance, 1));
      positions.set(id, {
        x: home.x + (point.x - home.x) * scale,
        y: home.y + (point.y - home.y) * scale,
      });
    }
    yield* separate(attached, positions, radius);
  }

  const groups: string[][] = [];
  for (const node of arrivals) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    const group = [node.id];
    for (let i = 0; i < group.length; i += 1) {
      for (const next of neighbors.get(group[i]!) ?? []) {
        if (visited.has(next.id)) continue;
        visited.add(next.id);
        group.push(next.id);
      }
    }
    groups.push(group);
  }
  groups.sort((a, b) => b.length - a.length);

  // How far the map reaches in each landing direction; loose groups settle just past that.
  let rim: ReturnType<typeof rimOf> | null = positions.size > 0 ? rimOf(positions, radius) : null;
  const landed: Array<{ x: number; y: number; reach: number }> = [];
  for (const group of groups) {
    const local = new Map<string, Point>();
    group.forEach((id, i) => {
      const around = (neighbors.get(id) ?? []).flatMap((next) => {
        const point = local.get(next.id);
        return point ? [{ ...point, w: next.w }] : [];
      });
      const center = weightedCentroid(around) ?? { x: 0, y: 0 };
      const offset = i === 0 ? { x: 0, y: 0 } : phyllotaxis(i, 1);
      const reach = Math.hypot(offset.x, offset.y) || 1;
      local.set(id, {
        x: center.x + (offset.x / reach) * radius(id) * 2,
        y: center.y + (offset.y / reach) * radius(id) * 2,
      });
    });
    if (group.length > 1) {
      yield* relax(group, new Set(group), edges, local);
      tighten(group, local, radius);
      yield* separate(group, local, radius);
    }
    const { center, reach } = circleAround(group, local, radius);
    const spot = rim ? landingSpot(rim, landed, reach) : { x: 0, y: 0 };
    if (rim) landed.push({ ...spot, reach });
    for (const id of group) {
      const point = local.get(id)!;
      positions.set(id, { x: point.x - center.x + spot.x, y: point.y - center.y + spot.y });
    }
    rim ??= rimOf(positions, radius);
    yield;
  }
  return positions;
}

/** Runs `arrange` to completion. */
export const arrangeNow = (input: ArrangeInput): Map<string, Point> => {
  const run = arrange(input);
  for (;;) {
    const step = run.next();
    if (step.done) return step.value;
  }
};
