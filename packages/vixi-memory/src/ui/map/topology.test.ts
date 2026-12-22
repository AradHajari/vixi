import { describe, expect, it } from "vite-plus/test";

import type { GraphEntity, GraphLink, GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import { SELF_ENTITY_ID } from "../../core/schema.ts";
import {
  buildTopology,
  matchCommunities,
  projectEntities,
  selectTies,
  tieId,
  visibleGraph,
} from "./topology.ts";

const entity = (id: string, mass = 1): GraphEntity => ({
  id,
  name: id.toUpperCase(),
  etype: "thing",
  domainId: null,
  parentId: null,
  x: null,
  y: null,
  mass,
  createdAt: 0,
});

const memory = (id: string, entityIds: ReadonlyArray<string>, weight = 0.5): GraphMemory => ({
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
});

const link = (from: string, to: string, type: string): GraphLink => ({
  id: `${type}:${from}:${to}`,
  from,
  to,
  type,
  predicate: null,
  weight: 0.3,
});

const snapshot = (parts: Partial<GraphSnapshot>): GraphSnapshot => ({
  revision: 1,
  domains: [],
  entities: [],
  links: [],
  memories: [],
  ...parts,
});

/** Two triangles, each held together by two memories, joined by one weak memory. */
const twoClusters = (revision = 1): GraphSnapshot =>
  snapshot({
    revision,
    entities: [
      ...["a1", "a2", "a3"].map((id, i) => entity(id, 3 - i)),
      ...["b1", "b2", "b3"].map((id, i) => entity(id, 3 - 0.2 * i)),
    ],
    memories: [
      memory("ma", ["a1", "a2", "a3"], 0.9),
      memory("mb", ["a1", "a2", "a3"], 0.8),
      memory("mc", ["b1", "b2", "b3"], 0.9),
      memory("md", ["b1", "b2", "b3"], 0.8),
      memory("bridge", ["a3", "b3"], 0.1),
    ],
  });

const labels = (graph: GraphSnapshot) =>
  buildTopology(graph).communities.flatMap((community) => community.label ?? []);

describe("visibleGraph", () => {
  it("shows nothing for a new memory, not even the seeded self entity", () => {
    const fresh = snapshot({ entities: [entity(SELF_ENTITY_ID, 0)] });
    expect(visibleGraph(fresh).entities).toEqual([]);
    expect(buildTopology(visibleGraph(fresh))).toMatchObject({ ties: [], communities: [] });
    const mentioned = snapshot({
      entities: fresh.entities,
      memories: [memory("m", [SELF_ENTITY_ID])],
    });
    expect(visibleGraph(mentioned).entities).toHaveLength(1);
  });
});

describe("projectEntities", () => {
  it("shares each memory's weight across its pairs and adds explicit links, without self", () => {
    const graph = snapshot({
      entities: ["a", "b", "c", SELF_ENTITY_ID].map((id) => entity(id)),
      memories: [
        memory("pair", [SELF_ENTITY_ID, "a", "b"], 0.6),
        memory("triple", ["a", "b", "c"], 0.4),
        { ...memory("gone", ["a", "c"], 0.9), state: "archived" },
      ],
      links: [
        link("a", "b", "REL"),
        { ...link("b", "a", "REL"), id: "second" },
        link("c", "a", "PART_OF"),
        link("b", "c", "ASSOC"),
      ],
    });
    const weights = Object.fromEntries(
      projectEntities(graph).map((tie) => [tieId(tie.a, tie.b), tie.weight]),
    );
    expect(Object.keys(weights).sort()).toEqual(["a|b", "a|c", "b|c"]);
    expect(weights["a|b"]).toBeCloseTo(0.6 + 0.2 + 1);
    expect(weights["a|c"]).toBeCloseTo(0.2 + 0.5);
    expect(weights["b|c"]).toBeCloseTo(0.2);
  });
});

describe("selectTies", () => {
  it("keeps a maximum spanning forest and every node's three strongest ties", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const pairs = ids.flatMap((a, i) =>
      ids.slice(i + 1).map((b, j) => ({ a, b, weight: 1 / (1 + i + j) })),
    );
    const ties = selectTies([...pairs, { a: "x", b: "y", weight: 0.01 }]);
    // Two components of six and two nodes: five edges plus one.
    expect(ties.filter((tie) => tie.forest)).toHaveLength(6);
    expect(ties.find((tie) => tie.id === "x|y")?.forest).toBe(true);
    for (const id of ids) {
      const strongest = ties.filter((tie) => tie.a === id || tie.b === id).slice(0, 3);
      expect(strongest.every((tie) => tie.drawn)).toBe(true);
    }
    expect(ties.some((tie) => !tie.drawn)).toBe(true);
  });
});

describe("buildTopology", () => {
  it("finds the same communities whatever order the rows come in", () => {
    const graph = twoClusters();
    const shuffled = {
      ...graph,
      entities: graph.entities.toReversed(),
      memories: graph.memories.toReversed(),
    };
    const { communities } = buildTopology(graph);
    expect(communities.map((community) => community.members)).toEqual([
      ["a1", "a2", "a3"],
      ["b1", "b2", "b3"],
    ]);
    expect(buildTopology(shuffled).communities).toEqual(communities);
  });

  it("names a cluster after its heaviest entity, and the second when it is nearly as heavy", () => {
    // a: masses 3, 2, 1 (2 ≥ 60% of 3); b: 3, 2.8, 2.6.
    expect(labels(twoClusters())).toEqual(["A1 · A2", "B1 · B2"]);
    const graph = twoClusters();
    const lopsided = graph.entities.map((e) => (e.id === "a2" ? { ...e, mass: 1.5 } : e));
    expect(labels({ ...graph, entities: lopsided })[0]).toBe("A1");
  });

  it("is cached by revision", () => {
    const first = buildTopology(twoClusters(7));
    expect(buildTopology(twoClusters(7), first)).toBe(first);
    expect(buildTopology(twoClusters(8), first)).not.toBe(first);
  });

  it("keeps a community's id when its heaviest member changes and members join", () => {
    const first = buildTopology(twoClusters(1));
    const next = twoClusters(2);
    const grown: GraphSnapshot = {
      ...next,
      entities: [
        ...next.entities.map((e) => (e.id === "a3" ? { ...e, mass: 9 } : e)),
        entity("a4"),
      ],
      memories: [...next.memories, memory("me", ["a1", "a4"], 0.9)],
    };
    const second = buildTopology(grown, first);
    expect(second.communityOf.get("a4")?.id).toBe(first.communityOf.get("a1")!.id);
    expect(second.communityOf.get("a4")?.members[0]).toBe("a3");
    expect(second.communityOf.get("b1")!.id).toBe(first.communityOf.get("b1")!.id);
    expect(buildTopology(grown).communityOf.get("a4")?.id).toBe("a3");
  });

  it.each([
    {
      why: "fewer than three entities",
      graph: snapshot({
        entities: [entity("a"), entity("b")],
        memories: [memory("m1", ["a", "b"]), memory("m2", ["a", "b"])],
      }),
    },
    {
      why: "only one shared memory",
      graph: snapshot({
        entities: [entity("a"), entity("b"), entity("c")],
        memories: [memory("m1", ["a", "b", "c"], 0.9), memory("m2", ["a"], 0.9)],
      }),
    },
    {
      why: "tied together by links instead of memories",
      graph: snapshot({
        entities: [entity("a"), entity("b"), entity("c")],
        links: [link("a", "b", "REL"), link("b", "c", "REL"), link("a", "c", "REL")],
      }),
    },
  ])("gives no halo or label to a group with $why", ({ graph }) => {
    const topology = buildTopology(graph);
    expect(topology.communities.every((community) => community.label === null)).toBe(true);
    expect(topology.communityOf.size).toBe(0);
  });

  it("gives no halo to a group tied more strongly to the outside than to itself", () => {
    // A ring of triangles whose corners are bound to the neighboring triangle.
    const groups = ["a", "b", "c", "d"].map((g) => [`${g}1`, `${g}2`, `${g}3`]);
    const graph = snapshot({
      entities: groups.flat().map((id) => entity(id)),
      memories: groups.flatMap((ids, i) => [
        memory(`in1${i}`, ids, 0.3),
        memory(`in2${i}`, ids, 0.3),
        ...ids.map((id, j) => memory(`out${i}${j}`, [id, groups[(i + 1 + j) % 4]![j]!], 0.6)),
      ]),
    });
    const topology = buildTopology(graph);
    const ties = new Map(topology.ties.map((tie) => [tie.id, tie]));
    for (const community of topology.communities) {
      const members = new Set(community.members);
      let internal = 0;
      let external = 0;
      for (const tie of ties.values()) {
        const ends = Number(members.has(tie.a)) + Number(members.has(tie.b));
        if (ends === 2) internal += tie.weight;
        if (ends === 1) external += tie.weight;
      }
      if (internal <= external) expect(community.label).toBeNull();
    }
    expect(topology.communities.some((community) => community.label === null)).toBe(true);
  });
});

describe("matchCommunities", () => {
  it("hands ids to the best overlap first and drops overlaps under 0.4", () => {
    const previous = [
      { id: "p", members: ["a", "b", "c", "d"] },
      { id: "q", members: ["x", "y"] },
    ];
    expect(
      matchCommunities(
        [
          ["a", "b", "c"],
          ["d", "e", "f"],
          ["x", "z", "w", "v"],
        ],
        previous,
      ),
    ).toEqual(["p", "d", "x"]);
  });

  it("never gives two communities one id", () => {
    const previous = [{ id: "a", members: ["b", "c", "d"] }];
    const ids = matchCommunities(
      [
        ["b", "c", "d"],
        ["a", "e"],
      ],
      previous,
    );
    expect(ids).toEqual(["a", "e"]);
  });
});
