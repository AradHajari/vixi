import { UndirectedGraph } from "graphology";
import louvainModule from "graphology-communities-louvain";

import type { GraphMemory, GraphSnapshot } from "../../core/graph.ts";
import { SELF_ENTITY_ID } from "../../core/schema.ts";
import { interop } from "./interop.ts";

const REL_WEIGHT = 1;
const PART_OF_WEIGHT = 0.5;
const TOP_EDGES = 3;
const MATCH_JACCARD = 0.4;
const SECOND_LABEL_SHARE = 0.6;
const HALO_MIN_ENTITIES = 3;
const HALO_MIN_MEMORIES = 2;

const louvain = interop(louvainModule);

/** An undirected tie between two entities, from the memories and explicit links they share. */
export interface Tie {
  readonly id: string;
  readonly a: string;
  readonly b: string;
  readonly weight: number;
  /** In the maximum spanning forest: the minimum that keeps every connected group connected. */
  readonly forest: boolean;
  /** In the forest or among the three strongest ties of either end. */
  readonly drawn: boolean;
}

export interface Community {
  /** Survives updates: inherited from the most similar previous community. */
  readonly id: string;
  /** Heaviest first. */
  readonly members: ReadonlyArray<string>;
  /** Null unless the group is cohesive enough to deserve a halo and a color. */
  readonly label: string | null;
}

export interface Topology {
  readonly revision: number;
  readonly ties: ReadonlyArray<Tie>;
  readonly communities: ReadonlyArray<Community>;
  /** Only members of communities that passed the halo gate. */
  readonly communityOf: ReadonlyMap<string, Community>;
}

export const EMPTY_TOPOLOGY: Topology = {
  revision: -1,
  ties: [],
  communities: [],
  communityOf: new Map(),
};

export const tieId = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export const hashId = (id: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return hash >>> 0;
};

/** Deterministic PRNG (mulberry32), so Louvain gives every device the same answer. */
const seededRandom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The entities a memory ties together: everyone it mentions except the user. */
export const tiedEntities = (memory: Pick<GraphMemory, "entityIds">): ReadonlyArray<string> => [
  ...new Set(memory.entityIds.filter((id) => id !== SELF_ENTITY_ID)),
];

/**
 * What the map shows. Self appears once a memory mentions it; until then the seeded row would be a
 * lone dot on a map that is meant to start empty.
 */
export const visibleGraph = (graph: GraphSnapshot): GraphSnapshot => {
  const seeded = graph.entities.some((entity) => entity.id === SELF_ENTITY_ID);
  if (!seeded || graph.memories.some((memory) => memory.entityIds.includes(SELF_ENTITY_ID))) {
    return graph;
  }
  return { ...graph, entities: graph.entities.filter((entity) => entity.id !== SELF_ENTITY_ID) };
};

/**
 * `w(a,b) = Σ weight(m) / (k_m − 1) + 1.0·REL + 0.5·PART_OF`, self excluded. `history` also counts
 * retired memories, to place entities only they mention.
 */
export const projectEntities = (
  graph: GraphSnapshot,
  history = false,
): ReadonlyArray<{ readonly a: string; readonly b: string; readonly weight: number }> => {
  const known = new Set(graph.entities.map((entity) => entity.id));
  known.delete(SELF_ENTITY_ID);
  const ties = new Map<string, { a: string; b: string; weight: number }>();
  const add = (from: string, to: string, weight: number) => {
    if (from === to || !known.has(from) || !known.has(to)) return;
    const id = tieId(from, to);
    const tie = ties.get(id);
    if (tie) tie.weight += weight;
    else ties.set(id, from < to ? { a: from, b: to, weight } : { a: to, b: from, weight });
  };
  for (const memory of graph.memories) {
    if (memory.state !== "active" && !history) continue;
    const ids = tiedEntities(memory).filter((id) => known.has(id));
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        add(ids[i]!, ids[j]!, memory.weight / (ids.length - 1));
      }
    }
  }
  // Several predicates between one pair are still one relationship.
  const structural = new Set<string>();
  const addOnce = (kind: string, from: string, to: string, weight: number) => {
    const key = `${kind}|${tieId(from, to)}`;
    if (structural.has(key)) return;
    structural.add(key);
    add(from, to, weight);
  };
  for (const link of graph.links) {
    if (link.type === "REL") addOnce("REL", link.from, link.to, REL_WEIGHT);
    else if (link.type === "PART_OF") addOnce("PART_OF", link.from, link.to, PART_OF_WEIGHT);
  }
  for (const entity of graph.entities) {
    if (entity.parentId !== null) addOnce("PART_OF", entity.id, entity.parentId, PART_OF_WEIGHT);
  }
  return [...ties.values()].filter((tie) => tie.weight > 0);
};

/** Marks the maximum spanning forest and each node's strongest ties. */
export const selectTies = (
  projected: ReadonlyArray<{ readonly a: string; readonly b: string; readonly weight: number }>,
): ReadonlyArray<Tie> => {
  const sorted = projected
    .map((tie) => ({ ...tie, id: tieId(tie.a, tie.b) }))
    .sort((x, y) => y.weight - x.weight || byId(x.id, y.id));
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!;
    let node = id;
    while (node !== root) {
      const next = parent.get(node) ?? root;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const drawnCount = new Map<string, number>();
  return sorted.map((tie) => {
    const a = find(tie.a);
    const b = find(tie.b);
    const forest = a !== b;
    if (forest) parent.set(a, b);
    // Ties arrive strongest first, so the first three seen at a node are its top three.
    const seenA = drawnCount.get(tie.a) ?? 0;
    const seenB = drawnCount.get(tie.b) ?? 0;
    drawnCount.set(tie.a, seenA + 1);
    drawnCount.set(tie.b, seenB + 1);
    return { ...tie, forest, drawn: forest || seenA < TOP_EDGES || seenB < TOP_EDGES };
  });
};

const louvainGroups = (
  ids: ReadonlyArray<string>,
  ties: ReadonlyArray<Tie>,
): ReadonlyArray<ReadonlyArray<string>> => {
  if (ties.length === 0) return [];
  const connected = new Set(ties.flatMap((tie) => [tie.a, tie.b]));
  const graph = new UndirectedGraph<Record<string, never>, { weight: number }>();
  for (const id of ids.toSorted(byId)) if (connected.has(id)) graph.addNode(id);
  for (const tie of ties.toSorted((x, y) => byId(x.id, y.id))) {
    graph.addEdgeWithKey(tie.id, tie.a, tie.b, { weight: tie.weight });
  }
  const mapping = louvain(graph, {
    getEdgeWeight: "weight",
    randomWalk: false,
    resolution: 1,
    rng: seededRandom(1),
  });
  const groups = new Map<number, string[]>();
  for (const [id, group] of Object.entries(mapping)) {
    const members = groups.get(group);
    if (members) members.push(id);
    else groups.set(group, [id]);
  }
  return [...groups.values()].filter((members) => members.length > 1);
};

const jaccard = (a: ReadonlyArray<string>, b: ReadonlySet<string>) => {
  let shared = 0;
  for (const id of a) if (b.has(id)) shared += 1;
  return shared / (a.length + b.size - shared);
};

/** Gives each group the id of the previous community it overlaps most, or its heaviest member's. */
export const matchCommunities = (
  groups: ReadonlyArray<ReadonlyArray<string>>,
  previous: ReadonlyArray<Pick<Community, "id" | "members">>,
): ReadonlyArray<string> => {
  const sets = previous.map((community) => ({
    id: community.id,
    members: new Set(community.members),
  }));
  const pairs = groups.flatMap((members, group) =>
    sets.flatMap((community) => {
      const score = jaccard(members, community.members);
      return score >= MATCH_JACCARD ? [{ group, id: community.id, score }] : [];
    }),
  );
  pairs.sort((x, y) => y.score - x.score || byId(x.id, y.id) || x.group - y.group);
  const ids = groups.map<string | null>(() => null);
  const taken = new Set<string>();
  for (const pair of pairs) {
    if (ids[pair.group] !== null || taken.has(pair.id)) continue;
    ids[pair.group] = pair.id;
    taken.add(pair.id);
  }
  return groups.map((members, group) => {
    const inherited = ids[group];
    if (inherited != null) return inherited;
    // A former namesake may have moved here while its old community lives on under its id.
    const id = members.find((member) => !taken.has(member)) ?? `${members[0]!}~${group}`;
    taken.add(id);
    return id;
  });
};

const isCohesive = (
  members: ReadonlySet<string>,
  ties: ReadonlyArray<Tie>,
  memories: ReadonlyArray<ReadonlyArray<string>>,
) => {
  if (members.size < HALO_MIN_ENTITIES) return false;
  let internal = 0;
  let external = 0;
  for (const tie of ties) {
    const ends = Number(members.has(tie.a)) + Number(members.has(tie.b));
    if (ends === 2) internal += tie.weight;
    else if (ends === 1) external += tie.weight;
  }
  if (internal <= external) return false;
  let shared = 0;
  for (const ids of memories) {
    if (ids.filter((id) => members.has(id)).length > 1) shared += 1;
    if (shared >= HALO_MIN_MEMORIES) return true;
  }
  return false;
};

/**
 * Everything structural the map draws, derived only from what the active memories share, so a
 * history snapshot of the same revision gives the same answer. Cached by revision; `previous` also keeps community ids, and so their colors, stable as the graph grows.
 */
export const buildTopology = (
  graph: GraphSnapshot,
  previous: Topology = EMPTY_TOPOLOGY,
): Topology => {
  if (previous.revision === graph.revision) return previous;
  const entities = new Map(graph.entities.map((entity) => [entity.id, entity]));
  const ties = selectTies(projectEntities(graph));
  const memories = graph.memories.filter((memory) => memory.state === "active").map(tiedEntities);
  const mass = (id: string) => entities.get(id)?.mass ?? 0;
  const groups = louvainGroups([...entities.keys()], ties)
    .map((members) => members.toSorted((a, b) => mass(b) - mass(a) || byId(a, b)))
    .sort((a, b) => byId(a[0]!, b[0]!));
  const ids = matchCommunities(groups, previous.communities);
  const communityOf = new Map<string, Community>();
  const communities = groups.map((members, index): Community => {
    const cohesive = isCohesive(new Set(members), ties, memories);
    const [first, second] = members as [string, string];
    const name = (id: string) => entities.get(id)?.name ?? id;
    const label =
      mass(second) >= SECOND_LABEL_SHARE * mass(first) && mass(second) > 0
        ? `${name(first)} · ${name(second)}`
        : name(first);
    const community = { id: ids[index]!, members, label: cohesive ? label : null };
    if (cohesive) for (const id of members) communityOf.set(id, community);
    return community;
  });
  return { revision: graph.revision, ties, communities, communityOf };
};
