import { describe, expect, it } from "vite-plus/test";

import type { GraphEntity, GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import { arrangeNow } from "./arrange.ts";
import {
  boundsOf,
  entityAppearance,
  FORCED_VISIBILITY,
  frameOf,
  GOLDEN_ANGLE,
  haloAlpha,
  levelFor,
  Lru,
  memoryAppearance,
  MIN_EXTENT,
  phyllotaxis,
  placeMemories,
  type Point,
  smoothstep,
  validAt,
  weightedCentroid,
  glColor,
  withAlpha,
  zoomAt,
} from "./layout.ts";

const entity = (id: string, x: number | null, y: number | null) =>
  ({
    id,
    name: id,
    etype: "thing",
    domainId: null,
    parentId: null,
    x,
    y,
    mass: 1,
    createdAt: 0,
  }) satisfies GraphEntity;

const memory = (id: string, entityIds: ReadonlyArray<string>, weight = 0.5) =>
  ({
    id,
    kind: "fact",
    text: id,
    state: "active",
    scope: "global",
    weight,
    tier: "warm",
    pinned: false,
    validFrom: 0,
    validTo: null,
    retractedAt: null,
    compressedInto: null,
    disputed: false,
    expiresAt: null,
    reviewAt: null,
    gen: 0,
    truth: 1,
    entityIds,
  }) satisfies GraphMemory;

const snapshot = (parts: Partial<GraphSnapshot>): GraphSnapshot => ({
  revision: 1,
  domains: [],
  entities: [],
  links: [],
  memories: [],
  ...parts,
});

describe("smoothstep", () => {
  it("clamps outside the edges and eases in between", () => {
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
    expect(smoothstep(0, 1, 0.25)).toBeCloseTo(0.15625);
  });
});

describe("levelFor", () => {
  it("switches up at the threshold and down only below 0.85 of it", () => {
    expect(levelFor(0.3, "macro")).toBe("macro");
    expect(levelFor(0.45, "macro")).toBe("meso");
    expect(levelFor(0.4, "meso")).toBe("meso");
    expect(levelFor(0.38, "meso")).toBe("macro");
    expect(levelFor(1.6, "meso")).toBe("micro");
    expect(levelFor(1.4, "micro")).toBe("micro");
    expect(levelFor(1.3, "micro")).toBe("meso");
    expect(levelFor(0.1, "micro")).toBe("macro");
    expect(levelFor(5, "macro")).toBe("micro");
  });
});

describe("phyllotaxis", () => {
  it("places the k-th point at r = c·√k and θ = k·137.508°", () => {
    const point = phyllotaxis(4, 3);
    expect(Math.hypot(point.x, point.y)).toBeCloseTo(6);
    expect(Math.atan2(point.y, point.x)).toBeCloseTo(
      Math.atan2(Math.sin(4 * GOLDEN_ANGLE), Math.cos(4 * GOLDEN_ANGLE)),
    );
    expect(phyllotaxis(0, 5)).toEqual({ x: 0, y: 0 });
  });
});

describe("weightedCentroid", () => {
  it("weights each point and falls back to the plain mean for zero weights", () => {
    expect(
      weightedCentroid([
        { x: 0, y: 0, w: 1 },
        { x: 10, y: 0, w: 3 },
      ]),
    ).toEqual({ x: 7.5, y: 0 });
    expect(
      weightedCentroid([
        { x: 0, y: 0, w: 0 },
        { x: 10, y: 4, w: 0 },
      ]),
    ).toEqual({ x: 5, y: 2 });
    expect(weightedCentroid([])).toBeNull();
  });
});

describe("placeMemories", () => {
  it("spirals single-entity memories around their entity, heaviest first", () => {
    const graph = snapshot({
      entities: [entity("a", 100, 100)],
      memories: [memory("light", ["a"], 0.1), memory("heavy", ["a"], 0.9)],
    });
    const placed = placeMemories(graph);
    const distance = (id: string) => {
      const point = placed.get(id)!;
      return Math.hypot(point.x - 100, point.y - 100);
    };
    expect(distance("heavy")).toBeLessThan(distance("light"));
    expect(distance("heavy")).toBeGreaterThan(8);
  });

  it("puts multi-entity memories at the mass-weighted centroid", () => {
    const graph = snapshot({
      entities: [
        { ...entity("a", 0, 0), mass: 1 },
        { ...entity("b", 40, 0), mass: 3 },
      ],
      memories: [memory("both", ["a", "b"])],
    });
    expect(placeMemories(graph).get("both")).toEqual({ x: 30, y: 0 });
  });

  it("uses override positions and gathers memories about nothing below the map", () => {
    const graph = snapshot({
      entities: [entity("a", null, null)],
      memories: [memory("orphan", ["missing"]), memory("m", ["a", "a"])],
    });
    const placed = placeMemories(graph, new Map([["a", { x: 500, y: 0 }]]));
    expect(placed.get("orphan")!.y).toBeLessThan(-MIN_EXTENT / 5);
    expect(Math.hypot(placed.get("m")!.x - 500, placed.get("m")!.y)).toBeGreaterThan(5);
    const alone = placeMemories(snapshot({ memories: [memory("orphan", [])] }));
    expect(alone.get("orphan")).toEqual({ x: 0, y: 0 });
  });

  it("keeps active memories where they are when history joins the snapshot", () => {
    const entities = [entity("a", 0, 0)];
    const active = [memory("m1", ["a"], 0.4), memory("m2", ["a"], 0.2)];
    const retired = { ...memory("old", ["a"], 0.9), state: "archived" as const };
    const now = placeMemories(snapshot({ entities, memories: active }));
    const past = placeMemories(snapshot({ entities, memories: [retired, ...active] }));
    for (const [id, point] of now) expect(past.get(id)).toEqual(point);
  });
});

describe("frameOf", () => {
  it("frames a small map in the minimum extent, which opens at Micro", () => {
    const { span } = frameOf({ x: [-60, 60], y: [-40, 80] });
    expect(span).toBe(MIN_EXTENT);
    expect(levelFor(600 / span, "macro")).toBe("micro");
    expect(frameOf({ x: [0, 1000], y: [0, 10] })).toEqual({
      center: { x: 500, y: 5 },
      span: 1072,
    });
  });
});

describe("semantic zoom", () => {
  const overview = zoomAt(0.2);
  const meso = zoomAt(1);
  const micro = zoomAt(3);

  it("keeps recalled memories visible at Overview, where others are hidden", () => {
    expect(memoryAppearance(0.5, overview).alpha).toBe(0);
    const forced = memoryAppearance(0.05, overview, FORCED_VISIBILITY);
    expect(forced.visibility).toBe(FORCED_VISIBILITY);
    expect(forced.alpha).toBeGreaterThan(0.3);
    expect(forced.size * overview.px).toBeGreaterThanOrEqual(4);
  });

  it("shows memories as one-pixel dust at Meso and neurons at Micro", () => {
    const dust = memoryAppearance(0.5, meso);
    expect(dust.size * meso.px).toBeLessThanOrEqual(1);
    expect(dust.alpha).toBeGreaterThan(0.1);
    expect(memoryAppearance(0.5, micro).size).toBeCloseTo(2.9);
  });

  it("shows every entity at every zoom and dims them at Micro", () => {
    expect(entityAppearance(0, overview).alpha).toBeGreaterThanOrEqual(0.75);
    expect(entityAppearance(0, overview).size * overview.px).toBeGreaterThanOrEqual(3);
    expect(entityAppearance(1, meso).alpha).toBe(1);
    expect(entityAppearance(1, micro).alpha).toBeCloseTo(0.7);
  });

  it("fades halos with depth", () => {
    expect([overview, meso, micro].map((zoom) => haloAlpha(zoom).toFixed(2))).toEqual([
      "0.16",
      "0.10",
      "0.04",
    ]);
  });
});

describe("validAt", () => {
  const row = { state: "active", validFrom: 10, validTo: null, retractedAt: null } as const;

  it("shows a memory iff validFrom ≤ asOf < validTo, or currently valid when asOf is null", () => {
    const old = { ...row, state: "superseded", validTo: 20 } as const;
    expect(validAt(old, 15, 100)).toBe(true);
    expect(validAt(old, 20, 100)).toBe(false);
    expect(validAt(old, 5, 100)).toBe(false);
    expect(validAt(old, null, 100)).toBe(false);
    expect(validAt(row, null, 100)).toBe(true);
  });

  it("shows an archived memory only before it was archived", () => {
    const archived = { ...row, state: "archived", retractedAt: 50 } as const;
    expect(validAt(archived, 40, 100)).toBe(true);
    expect(validAt(archived, 50, 100)).toBe(false);
    expect(validAt(archived, null, 100)).toBe(false);
    expect(validAt({ ...archived, retractedAt: null }, 40, 100)).toBe(false);
  });
});

describe("Lru", () => {
  it("evicts the least recently touched keys beyond capacity", () => {
    const lru = new Lru<string>(2);
    expect(lru.touch("a")).toEqual([]);
    expect(lru.touch("b")).toEqual([]);
    lru.touch("a");
    expect(lru.touch("c")).toEqual(["b"]);
    expect([...lru.keys()]).toEqual(["a", "c"]);
  });
});

describe("withAlpha", () => {
  it("appends an alpha byte to 3- and 6-digit hex", () => {
    expect(withAlpha("#ff0000", 0.5)).toBe("#ff000080");
    expect(withAlpha("#0f0", 1)).toBe("#00ff00ff");
  });

  it("premultiplies for sigma's WebGL blending", () => {
    expect(glColor("#ff8000", 0.5)).toBe("#80400080");
    expect(glColor("#ff8000", 1)).toBe("#ff8000ff");
  });
});

describe("arrange", () => {
  const node = (id: string, mass = 1) => ({ id, mass, radius: 24 });
  const edge = (a: string, b: string, weight = 1) => ({ a, b, weight });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

  it("places nothing for an empty graph", () => {
    expect(arrangeNow({ nodes: [], edges: [], placed: new Map() }).size).toBe(0);
  });

  it("is deterministic, whatever order the nodes come in", () => {
    const nodes = ["a", "b", "c", "d", "e"].map((id) => node(id));
    const edges = [edge("a", "b"), edge("b", "c"), edge("d", "e")];
    const once = arrangeNow({ nodes, edges, placed: new Map() });
    const again = arrangeNow({ nodes: nodes.toReversed(), edges, placed: new Map() });
    expect(Object.fromEntries(again)).toEqual(Object.fromEntries(once));
  });

  it("never moves a settled node and puts an arrival next to its neighbor", () => {
    const placed = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 60, y: 0 }],
      ["far", { x: 900, y: 0 }],
    ]);
    const after = arrangeNow({
      nodes: [node("a"), node("b"), node("far"), node("new")],
      edges: [edge("a", "b"), edge("far", "new")],
      placed,
    });
    for (const [id, point] of placed) expect(after.get(id)).toEqual(point);
    const reach = distance(after.get("new")!, placed.get("far")!);
    expect(reach).toBeGreaterThan(40);
    expect(reach).toBeLessThan(200);
  });

  it("sets isolated arrivals down just outside the map, clear of each other", () => {
    const placed = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 60, y: 0 }],
    ]);
    const loose = ["x", "y", "z"];
    const after = arrangeNow({
      nodes: [node("a"), node("b"), ...loose.map((id) => node(id))],
      edges: [edge("a", "b")],
      placed,
    });
    const points = [...after.values()];
    for (const id of loose) {
      const point = after.get(id)!;
      expect(distance(point, { x: 30, y: 0 })).toBeLessThan(200);
      for (const other of points) {
        if (other !== point) expect(distance(point, other)).toBeGreaterThanOrEqual(47);
      }
    }
  });

  it("keeps a small brain small enough to open at Micro", () => {
    const nodes = ["a", "b", "c", "d", "e", "f"].map((id) => node(id));
    const edges = [edge("a", "b"), edge("a", "c"), edge("b", "c"), edge("d", "e")];
    const placed = arrangeNow({ nodes, edges, placed: new Map() });
    const { span } = frameOf(boundsOf(placed.values()));
    expect(levelFor(600 / span, "macro")).toBe("micro");
  });
});
