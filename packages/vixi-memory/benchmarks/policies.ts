/**
 * Eight ways to run the same three years through the real `MemoryStore`. Nothing here reimplements
 * the engine: an ablation withholds an input, uses a documented bypass, or holds one column still.
 */
import { openNodeSqlite } from "../src/core/adapters/nodeSqlite.ts";
import {
  ARCHIVE_RETRIEVABILITY,
  DORMANT_ARCHIVE_DAYS,
  planAssocPrune,
  planContradictions,
  planEntityMerges,
} from "../src/core/consolidate.ts";
import { planUse, type OpPayload } from "../src/core/ops.ts";
import { IMPORTANCE, QUALITY, retrievability } from "../src/core/plasticity.ts";
import type { ScopeContext } from "../src/core/scope.ts";
import { num, type StorageAdapter } from "../src/core/storage.ts";
import { MemoryInputError, MemoryStore } from "../src/core/store.ts";
import { WEIGHT_COLUMNS, estimateTokens, memoryWeight, tokenize } from "../src/core/views.ts";
import { hashSeed, seededRng } from "./rng.ts";
import { repoName } from "./vocabulary.ts";
import { DAY_MS, type Claim, type WriteEvent } from "./world.ts";

export const POLICIES = [
  "full",
  "add-only",
  "decay-only",
  "-ppr",
  "-negative",
  "-truthDecay",
  "-scope",
  "-admission",
] as const;
export type Policy = (typeof POLICIES)[number];

/** What the MCP recall tool asks for. */
const RECALL_BUDGET = 400;
const NEVER_STALE = Date.UTC(9999, 0, 1);

/**
 * `-ppr`: the statements that read a node's neighbours find none, so activation never leaves the
 * seeds. `recall` below checks the outcome (PPR equals plain relevance), so a reworded query in
 * the engine fails the run instead of quietly switching the ablation off.
 */
const NEIGHBOUR_READS = [
  "SELECT me.entity_id, me.role FROM memory_entity me JOIN entity",
  "SELECT me.memory_id, me.role, m.kind FROM memory_entity me JOIN memory",
  "(id = (SELECT parent_id FROM entity WHERE id = ?) OR parent_id = ?)",
  "SELECT src, dst, type, w_cache FROM link WHERE src = ? OR dst = ?",
];

const withoutSpreading = (db: StorageAdapter): StorageAdapter => ({
  ...db,
  prepare: (sql) => {
    const statement = db.prepare(sql);
    return NEIGHBOUR_READS.some((read) => sql.includes(read))
      ? { ...statement, all: () => [] }
      : statement;
  },
});

/** Holds V at 1. The engine only ever moves `evidence_at` forward, so once is enough. */
const holdTruth = (db: StorageAdapter, alsoConfirmed: boolean) =>
  db.exec(`CREATE TEMP TRIGGER hold_truth AFTER INSERT ON main.memory BEGIN
    UPDATE memory SET evidence_at = ${NEVER_STALE}
      ${alsoConfirmed ? ", confirmed_at = IFNULL(confirmed_at, NEW.valid_from)" : ""}
    WHERE id = NEW.id;
  END`);

/** v1's archival rule: one clock, and nobody exempt but pins. */
const archiveV1 = (db: StorageAdapter, now: number): ReadonlyArray<OpPayload> =>
  db
    .prepare(
      `SELECT id, ${WEIGHT_COLUMNS} FROM memory
       WHERE state = 'active' AND pinned = 0 AND IFNULL(last_at, valid_from) < ? ORDER BY id`,
    )
    .all(now - DORMANT_ARCHIVE_DAYS * DAY_MS)
    .flatMap((row): ReadonlyArray<OpPayload> => {
      const { stability, lastAt } = memoryWeight(row, now);
      return retrievability((now - lastAt) / DAY_MS, stability) >= ARCHIVE_RETRIEVABILITY
        ? []
        : [{ type: "memory.retract", payload: { id: String(row.id), mode: "archive" } }];
    });

export interface Recalled {
  readonly id: string;
  readonly weight: number;
}

export interface Counters {
  /** Fact writes the gate turned away, and noise writes it let in. */
  factsRejected: number;
  noiseAdmitted: number;
  noiseRejected: number;
  /** A changed value the novelty gate took for the old statement said again. */
  changesSwallowed: number;
  pinsRefused: number;
  dismissed: number;
  overridden: number;
  confirmed: number;
  compressed: number;
  hibernated: number;
  woken: number;
  archived: number;
  evicted: number;
}

export interface PolicyStore {
  readonly policy: Policy;
  readonly store: MemoryStore;
  readonly counters: Counters;
  readonly startSession: (repo: string) => void;
  readonly write: (event: WriteEvent, repo: string) => void;
  readonly recall: (query: string, repo: string) => ReadonlyArray<Recalled>;
  readonly markUsed: (ids: ReadonlyArray<string>) => void;
  readonly pin: (facet: string, by: "user" | "agent") => void;
  readonly feedback: (id: string, verdict: "confirm" | "dismiss" | "override") => void;
  readonly sleep: () => void;
  /** What a stored memory says about the world, by the words it holds. */
  readonly claimsOf: (id: string) => ReadonlyArray<Claim>;
  /** Weight of the strongest active memory saying this, if any. */
  readonly activeWeight: (facet: string, value: string) => number | undefined;
  /** The cards the user would be shown; none for baselines without a Checkup. */
  readonly checkup: () => ReadonlyArray<{ readonly id: string; readonly scope: string }>;
}

export const openPolicy = (
  policy: Policy,
  options: {
    readonly seed: number;
    readonly clock: { now: number };
    readonly path?: string | undefined;
    /** Checkout of a repo, holding the README the admission gate reads. */
    readonly cwdOf: (repo: string) => string | undefined;
  },
): PolicyStore => {
  const { clock } = options;
  const raw = openNodeSqlite(options.path ?? ":memory:");
  const store = MemoryStore.open({
    storage: policy === "-ppr" ? withoutSpreading(raw) : raw,
    deviceId: "bench",
    clock: () => clock.now,
    random: seededRng(hashSeed(`${options.seed}/ids`)),
  });
  const { db } = store;
  if (policy === "-truthDecay") holdTruth(db, false);
  // v1 had no cap on what unconfirmed repetition could earn; a confirmation lifts v2's.
  if (policy === "decay-only") holdTruth(db, true);

  const claims = new Map<string, Array<Claim>>();
  const factMemories = new Map<string, Array<string>>();
  const counters: Counters = {
    factsRejected: 0,
    noiseAdmitted: 0,
    noiseRejected: 0,
    changesSwallowed: 0,
    pinsRefused: 0,
    dismissed: 0,
    overridden: 0,
    confirmed: 0,
    compressed: 0,
    hibernated: 0,
    woken: 0,
    archived: 0,
    evicted: 0,
  };
  const emit = (ops: ReadonlyArray<OpPayload>) =>
    store.applyPlan(() => ({ ops, count: ops.length }));
  const context = (repo: string): ScopeContext =>
    policy === "-scope" ? {} : { cwd: options.cwdOf(repo), repo };

  const topicOf = (facet: string) => facet.slice(facet.lastIndexOf("/") + 1);
  const learn = (id: string, claim: Claim) => {
    const known = claims.get(id) ?? [];
    // A memory says what its words say. A write merged into it adds a claim only if it says the
    // same thing about another repo; a different value was swallowed, and the old words stay.
    const same = (other: Claim) =>
      claim.type === "fact" && other.type === "fact"
        ? claim.value === other.value && topicOf(claim.facet) === topicOf(other.facet)
        : claim.type === other.type;
    if (known.length > 0 && !known.some(same)) {
      if (claim.type === "fact") counters.changesSwallowed += 1;
      return;
    }
    known.push(claim);
    claims.set(id, known);
    if (claim.type === "fact") {
      const key = `${claim.facet}=${claim.value}`;
      factMemories.set(key, [...(factMemories.get(key) ?? []), id]);
    }
  };
  const isActive = (id: string) =>
    db.prepare("SELECT 1 FROM memory WHERE id = ? AND state = 'active'").get(id) !== undefined;

  const appendOnly = (event: WriteEvent, repo: string) => {
    const id = store.newId();
    emit([
      {
        type: "memory.assert",
        payload: {
          id,
          kind: "fact",
          text: event.text,
          scope: event.personal ? "personal" : repo,
          origin: event.origin,
          importance: IMPORTANCE.agent,
          sensitivity: 0,
        },
      },
    ]);
    learn(id, event.claim);
  };

  const write = (event: WriteEvent, repo: string) => {
    if (policy === "add-only") return appendOnly(event, repo);
    if (event.corrects !== undefined && event.claim.type === "fact") {
      const old = factMemories.get(`${event.claim.facet}=${event.corrects}`)?.findLast(isActive);
      if (old !== undefined) {
        const { memory } = store.correct(old, event.text, context(repo), event.origin);
        return learn(memory.id, event.claim);
      }
    }
    const result = store.remember(
      {
        statement: event.text,
        origin: event.origin,
        scope: event.personal || policy === "-scope" ? "personal" : "repo",
        // Scope is what is switched off, not the agent's knowledge of where it was working.
        about:
          policy === "-scope" && !event.personal ? [...event.about, repoName(repo)] : event.about,
        slot: event.slot,
        explicit: policy === "-admission" || policy === "decay-only" ? true : undefined,
      },
      context(repo),
    );
    if (result.memory === null) {
      if (event.claim.type === "fact") counters.factsRejected += 1;
      else counters.noiseRejected += 1;
      return;
    }
    if (event.claim.type !== "fact") counters.noiseAdmitted += 1;
    learn(result.memory.id, event.claim);
  };

  /** FTS over what is in scope, fused with recency: the usual append-only memory. */
  const appendOnlyRecall = (query: string, repo: string): ReadonlyArray<Recalled> => {
    const terms = tokenize(query);
    if (terms.length === 0) return [];
    const rows = db
      .prepare(
        `SELECT m.id, m.text, m.valid_from FROM fts f JOIN memory m ON m.id = f.item_id
         WHERE fts MATCH ? AND m.state = 'active' AND m.scope IN ('personal', ?)
         ORDER BY bm25(fts), m.id LIMIT 40`,
      )
      .all(terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR "), repo);
    const byAge = rows.toSorted(
      (a, b) => num(b.valid_from)! - num(a.valid_from)! || (String(a.id) < String(b.id) ? 1 : -1),
    );
    let used = 0;
    return rows
      .map((row, rank) => ({
        id: String(row.id),
        tokens: estimateTokens(`[fact] ${String(row.text)}`),
        score: 1 / (60 + rank + 1) + 1 / (60 + byAge.indexOf(row) + 1),
      }))
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
      .filter((row) => {
        if (used + row.tokens > RECALL_BUDGET) return false;
        used += row.tokens;
        return true;
      })
      .map((row) => ({ id: row.id, weight: 1 }));
  };

  const recall = (query: string, repo: string): ReadonlyArray<Recalled> => {
    if (policy === "add-only") return appendOnlyRecall(query, repo);
    const result = store.recall({ query, context: context(repo), budget: RECALL_BUDGET });
    if (
      policy === "-ppr" &&
      result.candidates.some(({ scores }) => Math.abs(scores.pprNorm - scores.relNorm) > 1e-9)
    ) {
      throw new Error("-ppr still spreads activation: the engine's neighbour queries changed.");
    }
    return result.included.map(({ memory }) => {
      const truth = memory.truth ?? 1;
      if ((policy === "-truthDecay" || policy === "decay-only") && truth !== 1) {
        throw new Error(`${policy} let truth decay to ${truth}.`);
      }
      return { id: memory.id, weight: memory.weight };
    });
  };

  const markUsed = (ids: ReadonlyArray<string>) => {
    if (ids.length === 0 || policy === "add-only") return;
    if (policy !== "decay-only") {
      store.markUsed(ids);
      return;
    }
    // v1: every memory recalled is reinforced and every pair linked, each as its own op.
    const { fresh, pairs } = planUse(db, ids, clock.now);
    emit([
      ...fresh.map((id): OpPayload => ({
        type: "reinforce",
        payload: { id, q: QUALITY.recalledUsed },
      })),
      ...pairs.map((pair): OpPayload => ({
        type: "link.upsert",
        payload: { ...pair, type: "ASSOC", origin: "recall", coactivation: 1 },
      })),
    ]);
  };

  const pin = (facet: string, by: "user" | "agent") => {
    if (policy === "add-only") return;
    const id = [...factMemories]
      .filter(([key]) => key.startsWith(`${facet}=`))
      .flatMap(([, ids]) => ids)
      .findLast(isActive);
    if (id === undefined) return;
    if (policy === "decay-only") {
      emit([{ type: "pin", payload: { id, pinned: true } }]);
      return;
    }
    try {
      store.pin(id, true, by);
    } catch (error) {
      if (!(error instanceof MemoryInputError) || error.reason !== "pin_limit") throw error;
      counters.pinsRefused += 1;
    }
  };

  const feedback = (id: string, verdict: "confirm" | "dismiss" | "override") => {
    if (policy === "add-only" || policy === "decay-only") return;
    if (policy === "-negative" && verdict !== "confirm") return;
    if (!isActive(id)) return;
    store.feedback(id, verdict, "user");
    if (verdict === "confirm") counters.confirmed += 1;
    else if (verdict === "dismiss") counters.dismissed += 1;
    else counters.overridden += 1;
  };

  const sleep = () => {
    if (policy === "add-only") return;
    if (policy === "decay-only") {
      store.applyPlan(() => planEntityMerges(db));
      store.applyPlan(() => planContradictions(db));
      counters.archived += emit(archiveV1(db, clock.now));
      store.applyPlan(() => planAssocPrune(db));
      return;
    }
    const report = store.consolidate({ owner: "bench" });
    if (report === null) throw new Error("Consolidation lease was not free.");
    counters.compressed += report.compressed;
    counters.hibernated += report.hibernated;
    counters.archived += report.archived;
    counters.evicted += report.evicted;
  };

  const claimsOf = (id: string): ReadonlyArray<Claim> => {
    const known = claims.get(id);
    if (known !== undefined) return known;
    // An insight carries one member's exact words, and so exactly its claims.
    const source = db
      .prepare(
        `SELECT s.id FROM memory s JOIN memory i ON i.id = s.compressed_into
         WHERE i.id = ? AND s.text = i.text ORDER BY s.id`,
      )
      .all(id)
      .map((row) => String(row.id))
      .find((source) => claims.has(source));
    if (source === undefined) throw new Error(`Memory ${id} came from nowhere.`);
    const inherited = [...claims.get(source)!];
    claims.set(id, inherited);
    for (const claim of inherited) {
      if (claim.type !== "fact") continue;
      const key = `${claim.facet}=${claim.value}`;
      factMemories.set(key, [...(factMemories.get(key) ?? []), id]);
    }
    return inherited;
  };

  return {
    policy,
    store,
    counters,
    startSession: (repo) => {
      if (policy === "add-only" || policy === "decay-only" || policy === "-scope") return;
      if (store.wakeScope(repo) !== null) counters.woken += 1;
    },
    write,
    recall,
    markUsed,
    pin,
    feedback,
    sleep,
    claimsOf,
    activeWeight: (facet, value) =>
      (factMemories.get(`${facet}=${value}`) ?? [])
        .filter(isActive)
        .map((id) => store.requireMemory(id).weight)
        .sort((a, b) => b - a)[0],
    checkup: () =>
      policy === "add-only" || policy === "decay-only"
        ? []
        : store
            .checkup()
            .flatMap((card) =>
              card.type === "memory" ? [{ id: card.id, scope: card.memory.scope }] : [],
            ),
  };
};
