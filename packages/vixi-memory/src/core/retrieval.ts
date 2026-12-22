/**
 * Hybrid recall: lexical, trigram, optional vector and entity-linker seeds fused with RRF, then
 * personalized PageRank over the ≤2-hop neighborhood, then weight/scope scoring and budgeted MMR.
 * Read-only: neither recall nor explain writes anything.
 */
import { cosineInt8, fromBlob, type QuantizedVector } from "./embed.ts";
import { normName } from "./ops.ts";
import { SELF_ENTITY_ID } from "./schema.ts";
import { scopeFactor, visibleScopes, type ScopeChain } from "./scope.ts";
import { num, str, type StorageAdapter } from "./storage.ts";
import {
  MEMORY_COLUMNS,
  MEMORY_FROM,
  estimateTokens,
  jaccard,
  memoryLine,
  tokenize,
  toMemoryView,
  type MemoryState,
  type MemoryView,
} from "./views.ts";

const RRF_K = 60;
const SEED_LIMIT = 40;
const MAX_SUBGRAPH = 2_000;
const ENTITY_FAN_OUT = 100;
const PPR_ALPHA = 0.5;
const PPR_ITERATIONS = 10;
const MMR_LAMBDA = 0.7;
const PER_ENTITY_CAP = 2;
const EXPLAIN_TOP_NODES = 48;
const MMR_POOL = 200;
const MIN_LINE_TOKENS = 4;
/** bge-small-en-v1.5 puts unrelated sentence pairs around 0.4-0.6 cosine. */
const VECTOR_RELEVANCE = 0.6;
/** Shorter fragments match inside unrelated words ("eat" in "great"). */
const MIN_TRIGRAM_TERM = 4;
// Generic verbs that carry no topic: "what package manager do I use" is about package managers.
const WEAK_QUERY_WORDS = new Set(
  "use uses used using can could would should tell know remember get got make want need any about also just".split(
    " ",
  ),
);

export const SPREAD = {
  relation: 1.0,
  about: 0.9,
  REL: 0.8,
  REINFORCES: 0.7,
  LEARNED_FROM: 0.7,
  ASSOC: 0.6,
  PART_OF: 0.3,
  SUPERSEDES: 0.0,
  CONTRADICTS: 0.0,
} as const;

export interface RecallOptions {
  readonly query: string;
  readonly chain: ScopeChain;
  readonly now: number;
  /** Token budget for the packed result. */
  readonly budget: number;
  /** Items above this sensitivity never come back. */
  readonly maxSensitivity: number;
  readonly queryVector?: QuantizedVector | undefined;
  readonly embModel?: string | undefined;
  /** Extra seeds such as the active repo's entity. */
  readonly stickyEntityIds?: ReadonlyArray<string> | undefined;
  readonly aroundEntityId?: string | undefined;
  readonly exclude?: ReadonlySet<string> | undefined;
  /** Id or text of an item to explain the absence of. */
  readonly whyNot?: string | undefined;
}

export type SeedSource = "bm25" | "trigram" | "vector" | "linker" | "sticky";

export interface ExplainSeed {
  readonly id: string;
  readonly type: "memory" | "entity";
  readonly label: string;
  readonly ranks: Partial<Record<SeedSource, number>>;
  readonly rrf: number;
}

export type ExclusionReason =
  | "inactive"
  | "scope"
  | "sensitive"
  | "excluded"
  | "low_relevance"
  | "budget"
  | "redundant"
  | "entity_cap";

export interface ExplainCandidate {
  readonly memory: MemoryView;
  readonly line: string;
  readonly tokens: number;
  readonly scores: {
    readonly bm25Rank: number | null;
    readonly trigramRank: number | null;
    readonly vectorRank: number | null;
    readonly rel: number;
    readonly relNorm: number;
    readonly ppr: number;
    readonly pprNorm: number;
    readonly weight: number;
    readonly scope: number;
    readonly final: number;
  };
  readonly included: boolean;
  readonly reason: ExclusionReason | null;
}

export interface WhyNot {
  readonly target: string;
  readonly memoryId: string | null;
  readonly reason:
    | "not_found"
    | "inactive"
    | "scope"
    | "sensitive"
    | "not_reached"
    | "budget"
    | "redundant"
    | "entity_cap"
    | "excluded"
    | "included";
  readonly detail: string;
}

export interface RecallResult {
  readonly query: string;
  readonly seeds: ReadonlyArray<ExplainSeed>;
  /** Activation of the most active nodes after each PPR iteration (0 = personalization). */
  readonly iterations: ReadonlyArray<ReadonlyArray<{ readonly id: string; readonly a: number }>>;
  readonly candidates: ReadonlyArray<ExplainCandidate>;
  readonly included: ReadonlyArray<ExplainCandidate>;
  readonly budget: {
    readonly limit: number;
    readonly used: number;
    readonly cutoffScore: number | null;
  };
  readonly text: string;
  readonly subgraphSize: number;
  readonly whyNot: WhyNot | null;
}

const ftsPhrase = (token: string) => `"${token.replaceAll('"', '""')}"`;

type FtsTable = "fts" | "fts_trigram";

const matchAny = (tokens: ReadonlyArray<string>) => tokens.map(ftsPhrase).join(" OR ");
const placeholders = (values: ReadonlyArray<unknown>) => values.map(() => "?").join(", ");

const ftsHits = (
  db: StorageAdapter,
  table: FtsTable,
  tokens: ReadonlyArray<string>,
  source: { readonly join: string; readonly where: string; readonly params: ReadonlyArray<string> },
): ReadonlyArray<{ readonly id: string; readonly score: number }> => {
  if (tokens.length === 0) return [];
  try {
    return db
      .prepare(
        `SELECT f.item_id, bm25(${table}) AS score FROM ${table} f JOIN ${source.join}
         WHERE ${table} MATCH ? AND ${source.where} ORDER BY score, f.item_id LIMIT ?`,
      )
      .all(matchAny(tokens), ...source.params, SEED_LIMIT)
      .map((row) => ({ id: String(row.item_id), score: num(row.score) ?? 0 }));
  } catch {
    return [];
  }
};

/** Memories in any of `states`, wherever they live: for resolving a memory someone names. */
export const searchMemories = (
  db: StorageAdapter,
  query: string,
  states: ReadonlyArray<MemoryState>,
): ReadonlyArray<string> => {
  const tokens = tokenize(query);
  const source = {
    join: "memory m ON m.id = f.item_id",
    where: `m.state IN (${placeholders(states)})`,
    params: states,
  };
  return [
    ...new Set(
      (["fts", "fts_trigram"] as const).flatMap((table) =>
        ftsHits(db, table, tokens, source).map((hit) => hit.id),
      ),
    ),
  ];
};

/**
 * Best lexical matches. Dead and out-of-scope memories are filtered before the LIMIT, or enough of
 * them would evict every live match; entities get their own LIMIT for the same reason.
 */
const searchFts = (
  db: StorageAdapter,
  table: FtsTable,
  tokens: ReadonlyArray<string>,
  scopes: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  [
    ...ftsHits(db, table, tokens, {
      join: "memory m ON m.id = f.item_id",
      where: `m.state = 'active' AND m.scope IN (${placeholders(scopes)})`,
      params: scopes,
    }),
    ...ftsHits(db, table, tokens, {
      join: "entity e ON e.id = f.item_id",
      where: "e.state = 'active'",
      params: [],
    }),
  ]
    .sort((a, b) => a.score - b.score || (a.id < b.id ? -1 : 1))
    .map((hit) => hit.id);

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Entities whose name or alias appears as a whole word in the query. No model calls. */
export const linkEntities = (db: StorageAdapter, query: string): ReadonlyArray<string> => {
  const normalized = ` ${normName(query).replace(/[^\p{L}\p{N}@./+#-]+/gu, " ")} `;
  const linked: Array<{ id: string; length: number }> = [];
  for (const row of db
    .prepare("SELECT id, norm_name, aliases FROM entity WHERE state = 'active'")
    .all()) {
    const names = [String(row.norm_name), ...parseAliases(str(row.aliases))].filter(
      (name) => name.length >= 2,
    );
    const hit = names.find((name) =>
      new RegExp(`[\\s]${escapeRegExp(name)}[\\s]`, "u").test(normalized),
    );
    if (hit !== undefined) linked.push({ id: String(row.id), length: hit.length });
  }
  return linked.sort((a, b) => b.length - a.length).map((entry) => entry.id);
};

const parseAliases = (raw: string | null): ReadonlyArray<string> => {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((alias) => normName(String(alias))) : [];
  } catch {
    return [];
  }
};

const searchVectors = (
  db: StorageAdapter,
  query: QuantizedVector,
  model: string,
  scopes: ReadonlyArray<string>,
): ReadonlyArray<{ readonly id: string; readonly score: number }> => {
  const scored: Array<{ id: string; score: number }> = [];
  for (const row of db
    .prepare(
      `SELECT v.item_id, v.scale, v.vec FROM emb v JOIN memory m ON m.id = v.item_id
       WHERE v.model = ? AND m.state = 'active' AND m.scope IN (${placeholders(scopes)})`,
    )
    .all(model, ...scopes)) {
    const vec = row.vec;
    if (!(vec instanceof Uint8Array)) continue;
    scored.push({
      id: String(row.item_id),
      score: cosineInt8(query, fromBlob(vec, num(row.scale) ?? 1)),
    });
  }
  return scored
    .filter((entry) => entry.score > 0.2)
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, SEED_LIMIT);
};

/** Slots the query names by label ("package manager", "name") or by a multi-word example. */
const namedSlots = (db: StorageAdapter, query: string): ReadonlyArray<string> => {
  const normalized = ` ${normName(query).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const names = (phrase: string) => normalized.includes(` ${phrase} `);
  return db
    .prepare("SELECT key, examples FROM slot_registry ORDER BY key")
    .all()
    .flatMap((row) => {
      const key = String(row.key);
      const label = normName(key.slice(key.indexOf(".") + 1));
      const phrases = [label, ...parseAliases(str(row.examples)).filter((ex) => ex.includes(" "))];
      return phrases.some((phrase) => phrase.length >= 3 && names(phrase)) ? [key] : [];
    });
};

const slotMemories = (
  db: StorageAdapter,
  slots: ReadonlyArray<string>,
  scopes: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  slots.length === 0
    ? []
    : db
        .prepare(
          `SELECT id FROM memory WHERE state = 'active' AND slot IN (${placeholders(slots)})
             AND scope IN (${placeholders(scopes)})
           ORDER BY pinned DESC, importance DESC, id LIMIT ?`,
        )
        .all(...slots, ...scopes, SEED_LIMIT)
        .map((row) => String(row.id));

type NodeType = "memory" | "entity";

interface Graph {
  readonly types: Map<string, NodeType>;
  readonly edges: Map<string, Map<string, number>>;
}

const addEdge = (graph: Graph, a: string, b: string, weight: number) => {
  if (weight <= 0 || a === b) return;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    let out = graph.edges.get(from);
    if (out === undefined) {
      out = new Map();
      graph.edges.set(from, out);
    }
    out.set(to, Math.max(out.get(to) ?? 0, weight));
  }
};

/** Undefined for anything recall must not reach: dead items and memories outside the chain. */
const nodeType = (
  db: StorageAdapter,
  id: string,
  scopes: ReadonlyArray<string>,
): NodeType | undefined => {
  const memory = db.prepare("SELECT state, scope FROM memory WHERE id = ?").get(id);
  if (memory !== undefined) {
    return str(memory.state) === "active" && scopes.includes(String(memory.scope))
      ? "memory"
      : undefined;
  }
  return db.prepare("SELECT 1 FROM entity WHERE id = ? AND state = 'active'").get(id) === undefined
    ? undefined
    : "entity";
};

type Neighbor = { id: string; type: NodeType; weight: number };

const linkNeighbors = (
  db: StorageAdapter,
  id: string,
  scopes: ReadonlyArray<string>,
  found: Array<Neighbor>,
) => {
  for (const row of db
    .prepare("SELECT src, dst, type, w_cache FROM link WHERE src = ? OR dst = ?")
    .all(id, id)) {
    const other = String(row.src) === id ? String(row.dst) : String(row.src);
    const linkType = String(row.type) as keyof typeof SPREAD;
    const base = SPREAD[linkType] ?? 0;
    const weight = linkType === "ASSOC" ? base * (num(row.w_cache) ?? 0) : base;
    const otherType = nodeType(db, other, scopes);
    if (otherType !== undefined) found.push({ id: other, type: otherType, weight });
  }
};

const neighbors = (
  db: StorageAdapter,
  id: string,
  type: NodeType,
  scopes: ReadonlyArray<string>,
): ReadonlyArray<Neighbor> => {
  const found: Array<Neighbor> = [];
  if (type === "memory") {
    const kind = str(db.prepare("SELECT kind FROM memory WHERE id = ?").get(id)?.kind);
    for (const row of db
      .prepare(
        `SELECT me.entity_id, me.role FROM memory_entity me JOIN entity e ON e.id = me.entity_id
         WHERE me.memory_id = ? AND e.state = 'active'`,
      )
      .all(id)) {
      const structural = kind === "relation" && String(row.role) !== "about";
      found.push({
        id: String(row.entity_id),
        type: "entity",
        weight: structural ? SPREAD.relation : SPREAD.about,
      });
    }
    linkNeighbors(db, id, scopes, found);
    return found;
  }
  for (const row of db
    .prepare(
      `SELECT me.memory_id, me.role, m.kind FROM memory_entity me JOIN memory m ON m.id = me.memory_id
       WHERE me.entity_id = ? AND m.state = 'active' AND m.scope IN (${placeholders(scopes)})
       ORDER BY m.pinned DESC, m.importance DESC, m.id LIMIT ?`,
    )
    .all(id, ...scopes, ENTITY_FAN_OUT)) {
    const structural = String(row.kind) === "relation" && String(row.role) !== "about";
    found.push({
      id: String(row.memory_id),
      type: "memory",
      weight: structural ? SPREAD.relation : SPREAD.about,
    });
  }
  for (const row of db
    .prepare(
      "SELECT id FROM entity WHERE state = 'active' AND (id = (SELECT parent_id FROM entity WHERE id = ?) OR parent_id = ?)",
    )
    .all(id, id)) {
    found.push({ id: String(row.id), type: "entity", weight: SPREAD.PART_OF });
  }
  linkNeighbors(db, id, scopes, found);
  return found;
};

const buildGraph = (
  db: StorageAdapter,
  seeds: ReadonlyMap<string, NodeType>,
  scopes: ReadonlyArray<string>,
): Graph => {
  const graph: Graph = { types: new Map(seeds), edges: new Map() };
  let frontier = [...seeds.keys()];
  for (let hop = 0; hop < 2 && frontier.length > 0; hop += 1) {
    const next: Array<string> = [];
    for (const id of frontier) {
      const type = graph.types.get(id);
      if (type === undefined) continue;
      for (const neighbor of neighbors(db, id, type, scopes)) {
        if (!graph.types.has(neighbor.id)) {
          if (graph.types.size >= MAX_SUBGRAPH) continue;
          graph.types.set(neighbor.id, neighbor.type);
          next.push(neighbor.id);
        }
        addEdge(graph, id, neighbor.id, neighbor.weight);
      }
    }
    frontier = next;
  }
  return graph;
};

const topNodes = (activation: ReadonlyMap<string, number>) =>
  [...activation]
    .filter(([, a]) => a > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, EXPLAIN_TOP_NODES)
    .map(([id, a]) => ({ id, a }));

/** Personalized PageRank with restart α; dangling mass returns to the seeds. */
export const personalizedPageRank = (
  graph: Graph,
  personalization: ReadonlyMap<string, number>,
  iterations = PPR_ITERATIONS,
  alpha = PPR_ALPHA,
) => {
  const totals = new Map<string, number>();
  for (const [node, out] of graph.edges) {
    let total = 0;
    for (const weight of out.values()) total += weight;
    totals.set(node, total);
  }
  let current = new Map(personalization);
  const history = [topNodes(current)];
  for (let step = 0; step < iterations; step += 1) {
    const next = new Map<string, number>();
    let dangling = 0;
    for (const [node, mass] of current) {
      const out = graph.edges.get(node);
      const total = totals.get(node) ?? 0;
      if (out === undefined || total === 0) {
        dangling += mass;
        continue;
      }
      for (const [to, weight] of out) {
        next.set(to, (next.get(to) ?? 0) + (1 - alpha) * mass * (weight / total));
      }
    }
    for (const [node, p] of personalization) {
      next.set(node, (next.get(node) ?? 0) + (alpha + (1 - alpha) * dangling) * p);
    }
    let delta = 0;
    for (const node of new Set([...current.keys(), ...next.keys()])) {
      delta += Math.abs((next.get(node) ?? 0) - (current.get(node) ?? 0));
    }
    current = next;
    history.push(topNodes(current));
    if (delta < 1e-9) break;
  }
  return { activation: current, history };
};

const memoryRows = (db: StorageAdapter, ids: ReadonlyArray<string>, now: number) => {
  const views = new Map<string, MemoryView>();
  const statement = db.prepare(`SELECT ${MEMORY_COLUMNS} FROM ${MEMORY_FROM} WHERE m.id = ?`);
  for (const id of ids) {
    const row = statement.get(id);
    if (row !== undefined) views.set(id, toMemoryView(db, row, now));
  }
  return views;
};

const rankOf = (list: ReadonlyArray<string>, id: string): number | null => {
  const index = list.indexOf(id);
  return index < 0 ? null : index + 1;
};

const findTarget = (db: StorageAdapter, target: string): string | null => {
  if (db.prepare("SELECT 1 FROM memory WHERE id = ?").get(target) !== undefined) return target;
  return (
    searchMemories(db, target, ["active"])[0] ??
    searchMemories(db, target, ["superseded", "archived"])[0] ??
    null
  );
};

const REASON_DETAIL: Record<ExclusionReason, string> = {
  inactive: "It is not active.",
  scope: "Its scope is outside the active scope chain (a sibling repo, project or thread).",
  sensitive: "Its sensitivity is above what this recall may return.",
  excluded: "It was already sent in this thread.",
  low_relevance:
    "It shares no meaningful word, named entity or slot with the query; it was only reached through the graph.",
  budget: "It ranked below the token budget cutoff.",
  redundant: "It repeats an item that was already packed.",
  entity_cap: "Two memories about the same entity were already packed.",
};

export const recall = (db: StorageAdapter, options: RecallOptions): RecallResult => {
  const terms = tokenize(options.query).filter((token) => !WEAK_QUERY_WORDS.has(token));
  const scopes = visibleScopes(options.chain);
  const vectorHits =
    options.queryVector !== undefined && options.embModel !== undefined
      ? searchVectors(db, options.queryVector, options.embModel, scopes)
      : [];
  const linkedEntities = [
    ...(options.aroundEntityId === undefined ? [] : [options.aroundEntityId]),
    ...linkEntities(db, options.query),
  ];
  const slotHits = slotMemories(db, namedSlots(db, options.query), scopes);
  const lists: Record<SeedSource, ReadonlyArray<string>> = {
    bm25: searchFts(db, "fts", terms, scopes),
    trigram: searchFts(
      db,
      "fts_trigram",
      terms.filter((token) => token.length >= MIN_TRIGRAM_TERM),
      scopes,
    ),
    vector: vectorHits.map((hit) => hit.id),
    linker: [...linkedEntities, ...slotHits],
    sticky: options.stickyEntityIds ?? [],
  };
  // Without this floor, budgeted packing fills up with strong but unrelated memories reached
  // through hubs like the self entity. Sticky seeds and the self entity never count.
  const relevant = new Set([
    ...lists.bm25,
    ...lists.trigram,
    ...slotHits,
    ...vectorHits.filter((hit) => hit.score >= VECTOR_RELEVANCE).map((hit) => hit.id),
  ]);
  const queryEntities = new Set(linkedEntities.filter((id) => id !== SELF_ENTITY_ID));
  const isRelevant = (memory: MemoryView) =>
    relevant.has(memory.id) || memory.entities.some((entity) => queryEntities.has(entity.id));

  const seedTypes = new Map<string, NodeType>();
  const rrf = new Map<string, number>();
  const ranks = new Map<string, Partial<Record<SeedSource, number>>>();
  for (const source of Object.keys(lists) as Array<SeedSource>) {
    lists[source].forEach((id, index) => {
      const type = seedTypes.get(id) ?? nodeType(db, id, scopes);
      if (type === undefined) return;
      seedTypes.set(id, type);
      rrf.set(id, (rrf.get(id) ?? 0) + 1 / (RRF_K + index + 1));
      ranks.set(id, { ...ranks.get(id), [source]: index + 1 });
    });
  }

  const seeds: Array<ExplainSeed> = [...rrf]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([id, score]) => {
      const type = seedTypes.get(id)!;
      const label =
        type === "memory"
          ? String(db.prepare("SELECT text FROM memory WHERE id = ?").get(id)?.text ?? id)
          : String(db.prepare("SELECT name FROM entity WHERE id = ?").get(id)?.name ?? id);
      return { id, type, label, ranks: ranks.get(id) ?? {}, rrf: score };
    });

  const graph = buildGraph(db, seedTypes, scopes);
  let rrfTotal = 0;
  for (const value of rrf.values()) rrfTotal += value;
  const personalization = new Map<string, number>();
  for (const [id, value] of rrf) personalization.set(id, rrfTotal === 0 ? 0 : value / rrfTotal);
  const { activation, history } =
    personalization.size === 0
      ? { activation: new Map<string, number>(), history: [] }
      : personalizedPageRank(graph, personalization);

  const memoryIds = [...graph.types].filter(([, type]) => type === "memory").map(([id]) => id);
  const views = memoryRows(db, memoryIds, options.now);
  let maxRel = 0;
  let maxPpr = 0;
  for (const id of memoryIds) {
    maxRel = Math.max(maxRel, rrf.get(id) ?? 0);
    maxPpr = Math.max(maxPpr, activation.get(id) ?? 0);
  }

  const scored = memoryIds.flatMap((id) => {
    const memory = views.get(id);
    if (memory === undefined) return [];
    const rel = rrf.get(id) ?? 0;
    const ppr = activation.get(id) ?? 0;
    const relNorm = maxRel === 0 ? 0 : rel / maxRel;
    const pprNorm = maxPpr === 0 ? 0 : ppr / maxPpr;
    const scope = scopeFactor(memory.scope, options.chain);
    const final = (0.6 * relNorm + 0.4 * pprNorm) * (0.5 + 0.5 * memory.weight) * scope;
    const reason: ExclusionReason | null =
      memory.state !== "active"
        ? "inactive"
        : scope === 0
          ? "scope"
          : memory.sensitivity > options.maxSensitivity
            ? "sensitive"
            : options.exclude?.has(id) === true
              ? "excluded"
              : !isRelevant(memory)
                ? "low_relevance"
                : null;
    const line = memoryLine(memory);
    return [
      {
        memory,
        line,
        tokens: estimateTokens(line),
        reason,
        scores: {
          bm25Rank: rankOf(lists.bm25, id),
          trigramRank: rankOf(lists.trigram, id),
          vectorRank: rankOf(lists.vector, id),
          rel,
          relNorm,
          ppr,
          pprNorm,
          weight: memory.weight,
          scope,
          final,
        },
      },
    ];
  });
  scored.sort((a, b) => b.scores.final - a.scores.final || (a.memory.id < b.memory.id ? -1 : 1));

  // Budgeted MMR: value per token, penalized by similarity to what is already packed.
  const pool = scored
    .filter((candidate) => candidate.reason === null && candidate.scores.final > 0)
    .slice(0, MMR_POOL);
  const packed: Array<(typeof scored)[number]> = [];
  const verdicts = new Map<string, ExclusionReason | null>();
  const tokenSets = new Map(
    pool.map((candidate) => [candidate.memory.id, new Set(tokenize(candidate.memory.text))]),
  );
  const perEntity = new Map<string, number>();
  const topScore = pool[0]?.scores.final ?? 1;
  let used = 0;
  let cutoffScore: number | null = null;
  const remaining = new Set(pool);
  while (remaining.size > 0 && options.budget - used >= MIN_LINE_TOKENS) {
    let best: (typeof pool)[number] | undefined;
    let bestValue = Number.NEGATIVE_INFINITY;
    for (const candidate of remaining) {
      let similarity = 0;
      for (const chosen of packed) {
        similarity = Math.max(
          similarity,
          jaccard(tokenSets.get(candidate.memory.id)!, tokenSets.get(chosen.memory.id)!),
        );
      }
      const mmr = MMR_LAMBDA * (candidate.scores.final / topScore) - (1 - MMR_LAMBDA) * similarity;
      const value = mmr / Math.max(8, candidate.tokens);
      if (
        value > bestValue ||
        (value === bestValue && best !== undefined && candidate.memory.id < best.memory.id)
      ) {
        best = candidate;
        bestValue = value;
      }
    }
    if (best === undefined) break;
    remaining.delete(best);
    const redundant = packed.some(
      (chosen) =>
        jaccard(tokenSets.get(best!.memory.id)!, tokenSets.get(chosen.memory.id)!) >= 0.85,
    );
    // Container entities (self, repo, project) appear on nearly every memory in their scope,
    // so capping on them would cap an entire repo or profile at two lines.
    const primary = best.memory.entities.find(
      (entity) =>
        entity.id !== SELF_ENTITY_ID && entity.etype !== "repo" && entity.etype !== "project",
    )?.id;
    if (redundant) {
      verdicts.set(best.memory.id, "redundant");
    } else if (primary !== undefined && (perEntity.get(primary) ?? 0) >= PER_ENTITY_CAP) {
      verdicts.set(best.memory.id, "entity_cap");
    } else if (used + best.tokens > options.budget) {
      verdicts.set(best.memory.id, "budget");
      cutoffScore ??= best.scores.final;
    } else {
      used += best.tokens;
      packed.push(best);
      verdicts.set(best.memory.id, null);
      if (primary !== undefined) perEntity.set(primary, (perEntity.get(primary) ?? 0) + 1);
    }
  }

  const candidates: Array<ExplainCandidate> = scored.map((candidate) => {
    const verdict = verdicts.has(candidate.memory.id)
      ? verdicts.get(candidate.memory.id)!
      : "budget";
    const reason = candidate.reason ?? verdict;
    return { ...candidate, included: reason === null, reason };
  });
  const included = packed.map((candidate) =>
    candidates.find((entry) => entry.memory.id === candidate.memory.id)!,
  );

  let whyNot: WhyNot | null = null;
  if (options.whyNot !== undefined && options.whyNot.trim() !== "") {
    const target = options.whyNot.trim();
    const memoryId = findTarget(db, target);
    const candidate = candidates.find((entry) => entry.memory.id === memoryId);
    if (memoryId === null) {
      whyNot = { target, memoryId, reason: "not_found", detail: "No memory matches that." };
    } else if (candidate === undefined) {
      const view = memoryRows(db, [memoryId], options.now).get(memoryId);
      const scope = view === undefined ? 0 : scopeFactor(view.scope, options.chain);
      whyNot =
        view !== undefined && view.state !== "active"
          ? {
              target,
              memoryId,
              reason: "inactive",
              detail:
                view.state === "superseded"
                  ? `It was superseded by ${view.supersededBy ?? "a newer memory"}.`
                  : "It is archived.",
            }
          : scope === 0
            ? { target, memoryId, reason: "scope", detail: REASON_DETAIL.scope }
            : {
                target,
                memoryId,
                reason: "not_reached",
                detail:
                  "No seed from this query reached it within two hops: it shares no words, entity or link with the query.",
              };
    } else {
      whyNot =
        candidate.reason === null
          ? { target, memoryId, reason: "included", detail: "It was included." }
          : {
              target,
              memoryId,
              reason: candidate.reason === "low_relevance" ? "not_reached" : candidate.reason,
              detail: REASON_DETAIL[candidate.reason],
            };
    }
  }

  return {
    query: options.query,
    seeds,
    iterations: history,
    candidates,
    included,
    budget: { limit: options.budget, used, cutoffScore },
    text: included.map((candidate) => candidate.line).join("\n"),
    subgraphSize: graph.types.size,
    whyNot,
  };
};
