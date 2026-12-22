import { describe, expect, it } from "vite-plus/test";

import type { GraphEntity, GraphLink, GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import {
  aggregateHighways,
  domainHubPositions,
  GOLDEN_ANGLE,
  levelFor,
  Lru,
  phyllotaxis,
  placeMemories,
  smoothstep,
  validAt,
  weightedCentroid,
  glColor,
  withAlpha,
} from "./layout.ts";

const entity = (
  id: string,
  domainId: GraphEntity["domainId"],
  x: number | null,
  y: number | null,
) =>
  ({
    id,
    name: id,
    etype: "thing",
    domainId,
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

const link = (id: string, from: string, to: string, weight: number) =>
  ({ id, from, to, type: "REL", predicate: "uses", weight }) satisfies GraphLink;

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

describe("domainHubPositions", () => {
  it("puts hubs on a circle by angle in degrees", () => {
    const hubs = domainHubPositions(
      [
        { id: "identity", name: "Identity", angle: 0, colorToken: "prism.0" },
        { id: "people", name: "People", angle: 90, colorToken: "prism.2" },
      ],
      100,
    );
    expect(hubs.get("identity")).toEqual({ x: 100, y: 0 });
    expect(hubs.get("people")!.x).toBeCloseTo(0);
    expect(hubs.get("people")!.y).toBeCloseTo(100);
  });
});

describe("aggregateHighways", () => {
  it("sums link weights per unordered domain pair, skipping same-domain links", () => {
    const graph = snapshot({
      entities: [entity("a", "work", 0, 0), entity("b", "tools", 0, 0), entity("c", "work", 0, 0)],
      memories: [memory("m", ["b"])],
      links: [
        link("l1", "a", "b", 0.5),
        link("l2", "b", "c", 0.25),
        link("l3", "a", "c", 1),
        link("l4", "m", "a", 0.1),
      ],
    });
    expect(aggregateHighways(graph)).toEqual([
      { id: "hw:tools|work", from: "tools", to: "work", weight: 0.85, count: 3 },
    ]);
  });
});

describe("placeMemories", () => {
  it("spirals single-entity memories around their entity, heaviest first", () => {
    const graph = snapshot({
      entities: [entity("a", "work", 100, 100)],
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
        { ...entity("a", "work", 0, 0), mass: 1 },
        { ...entity("b", "tools", 40, 0), mass: 3 },
      ],
      memories: [memory("both", ["a", "b"])],
    });
    expect(placeMemories(graph).get("both")).toEqual({ x: 30, y: 0 });
  });

  it("uses override positions and places orphans around the origin", () => {
    const graph = snapshot({
      entities: [entity("a", "work", null, null)],
      memories: [memory("orphan", ["missing"]), memory("m", ["a", "a"])],
    });
    const placed = placeMemories(graph, new Map([["a", { x: 500, y: 0 }]]));
    expect(placed.get("orphan")).toEqual({ x: 0, y: 0 });
    expect(Math.hypot(placed.get("m")!.x - 500, placed.get("m")!.y)).toBeGreaterThan(5);
  });
});

describe("validAt", () => {
  it("shows a memory iff validFrom ≤ asOf < validTo, or currently valid when asOf is null", () => {
    const old = { validFrom: 10, validTo: 20 };
    expect(validAt(old, 15, 100)).toBe(true);
    expect(validAt(old, 20, 100)).toBe(false);
    expect(validAt(old, 5, 100)).toBe(false);
    expect(validAt(old, null, 100)).toBe(false);
    expect(validAt({ validFrom: 10, validTo: null }, null, 100)).toBe(true);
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
