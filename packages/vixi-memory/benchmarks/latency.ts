/**
 * Wall-clock experiments, on disk with WAL. The v1 side runs v1's own source, unpacked from git,
 * rather than an imitation of it; only the starvation test keeps a copy of v1's query, so that it
 * can run without history.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { openNodeSqlite } from "../src/core/adapters/nodeSqlite.ts";
import type { StorageAdapter } from "../src/core/storage.ts";
import { MemoryStore } from "../src/core/store.ts";
import { tokenize } from "../src/core/views.ts";
import { openPolicy, type PolicyStore } from "./policies.ts";
import { hashSeed, seededRng } from "./rng.ts";
import { databaseKb, simulate, type RunHooks } from "./simulate.ts";
import { percentile, round } from "./statistics.ts";
import { DAY_MS, T0, buildWorld, type World } from "./world.ts";

const V1_COMMIT = "e8ceea59f42";
const YEARS = [365, 730, 1_095] as const;
const SEED = 1;
const BATTERY_ROUNDS = 5;
/** Writes are sparse, so each year's distribution is taken over the half year before it. */
const WRITE_WINDOW_DAYS = 180;
const RECALL_BUDGET = 400;
const DEAD_ROWS = 45;
const LIVE_ROWS = 5;

/** v1's `searchFts` as of e8ceea59f42: the LIMIT applies before anything checks state or scope. */
const searchFtsV1 = (
  db: StorageAdapter,
  table: "fts" | "fts_trigram",
  tokens: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  db
    .prepare(
      `SELECT item_id, bm25(${table}) AS score FROM ${table} WHERE ${table} MATCH ? ORDER BY score LIMIT ?`,
    )
    .all(tokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" OR "), 40)
    .map((row) => String(row.item_id));

const COLOURS = [
  "amber",
  "cobalt",
  "crimson",
  "indigo",
  "olive",
  "scarlet",
  "teal",
  "umber",
  "ivory",
];
const NOUNS = ["harbor", "lantern", "meadow", "quarry", "summit"];

/** 45 dead or out-of-scope memories that match "zebra" better than the five live ones do. */
export const runStarvation = () => {
  const clock = { now: T0 };
  const store = MemoryStore.open({
    storage: openNodeSqlite(":memory:"),
    deviceId: "bench",
    clock: () => clock.now,
    random: seededRng(hashSeed("starvation")),
  });
  const here = { repo: "repo:nova-api" };
  const sibling = { repo: "repo:pulse-ui" };
  const save = (statement: string, scope: "repo" | "personal", context = here) => {
    clock.now += 1_000;
    const saved = store.remember({ statement, origin: "user", scope, about: [] }, context);
    return saved.memory.id;
  };
  for (let index = 0; index < DEAD_ROWS; index += 1) {
    const words = `${COLOURS[index % 9]} ${NOUNS[Math.floor(index / 9)]}`;
    const kind = index % 3;
    const id = save(`Zebra zebra ${words}`, "repo", kind === 2 ? sibling : here);
    if (kind === 0) store.archive(id);
    if (kind === 1) store.correct(id, `Heron ${words} ${index}`, here, "user");
  }
  const live = [
    "The nightly import job writes its summary for the finance team beside a zebra crossing map",
    "Our longest running experiment compares checkout layouts and is internally known as zebra",
    "Printed address labels go through an old thermal zebra device in the second floor office",
    "Customers on the legacy plan were moved to a new contract whose codename was once zebra",
    "The accessibility review asked for softer zebra stripes in every dense financial table",
  ].map((statement) => save(statement, "personal"));
  const query = "zebra";
  const seeds = new Set(
    (["fts", "fts_trigram"] as const).flatMap((table) =>
      searchFtsV1(store.db, table, tokenize(query)),
    ),
  );
  const recalled = new Set(
    store
      .recall({ query, context: here, budget: RECALL_BUDGET })
      .included.map(({ memory }) => memory.id),
  );
  store.close();
  return {
    deadRows: DEAD_ROWS,
    liveRows: LIVE_ROWS,
    found: {
      v1PostFilter: live.filter((id) => seeds.has(id)).length,
      v2PreFilter: live.filter((id) => recalled.has(id)).length,
    },
  };
};

interface V1 {
  readonly MemoryStore: typeof MemoryStore;
  readonly openNodeSqlite: typeof openNodeSqlite;
  readonly remove: () => void;
}

const loadV1 = async (): Promise<V1> => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "growthring-v1-"));
  const remove = () => NodeFS.rmSync(dir, { recursive: true, force: true });
  try {
    const root = NodePath.join(import.meta.dirname, "../../..");
    const source = "packages/vixi-memory/src/core";
    const archive = NodeChildProcess.execFileSync("git", ["archive", V1_COMMIT, source], {
      cwd: root,
      maxBuffer: 64 * 1_024 * 1_024,
    });
    NodeChildProcess.execFileSync("tar", ["-x", "-C", dir], { input: archive });
    NodeFS.writeFileSync(NodePath.join(dir, "package.json"), '{"type":"module"}');
    const load = (file: string): Promise<unknown> =>
      import(NodeURL.pathToFileURL(NodePath.join(dir, source, file)).href);
    // v1's public surface is a subset of today's for everything used here.
    const store = (await load("store.ts")) as Pick<V1, "MemoryStore">;
    const adapter = (await load("adapters/nodeSqlite.ts")) as Pick<V1, "openNodeSqlite">;
    return {
      MemoryStore: store.MemoryStore,
      openNodeSqlite: adapter.openNodeSqlite,
      remove,
    };
  } catch (error) {
    remove();
    throw new Error(`The v1 comparison needs commit ${V1_COMMIT} in this clone.`, { cause: error });
  }
};

/** v1 driven the way v1 was: no gate, no feedback, every recall marked. */
const openV1 =
  (v1: V1): typeof openPolicy =>
  (policy, { clock, path, seed }): PolicyStore => {
    const store = v1.MemoryStore.open({
      storage: v1.openNodeSqlite(path ?? ":memory:"),
      deviceId: "bench",
      clock: () => clock.now,
    });
    const base = openPolicy("add-only", { seed, clock, cwdOf: () => undefined });
    base.store.close();
    return {
      ...base,
      policy,
      store,
      write: (event, repo) => {
        store.remember(
          {
            statement: event.text,
            origin: event.origin,
            scope: event.personal ? "personal" : "repo",
            about: event.about,
            slot: event.slot,
          },
          { repo },
        );
      },
      recall: (query, repo) =>
        store
          .recall({ query, context: { repo }, budget: RECALL_BUDGET })
          .included.map(({ memory }) => ({ id: memory.id, weight: memory.weight })),
      markUsed: (ids) => {
        store.markUsed(ids);
      },
      pin: () => undefined,
      feedback: () => undefined,
      sleep: () => {
        store.consolidate({ owner: "bench" });
      },
      // Only quality scores need to know what a memory says, and v1's are not taken here.
      claimsOf: () => [{ type: "docs", repo: "repo:nova-api", at: 0 }],
      activeWeight: () => undefined,
      checkup: () => [],
    };
  };

const distribution = (samples: ReadonlyArray<number>) => ({
  samples: samples.length,
  p50: round(percentile(samples, 0.5), 3),
  p95: round(percentile(samples, 0.95), 3),
  p99: round(percentile(samples, 0.99), 3),
});

const elapsed = (run: () => void) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

const measure = (
  world: World,
  dir: string,
  name: string,
  engine: {
    readonly open?: typeof openPolicy;
    readonly reopen: (path: string) => { readonly rebuild: () => void; readonly close: () => void };
  },
) => {
  const writes: Array<{ readonly day: number; readonly ms: number }> = [];
  const years: Array<{
    readonly year: number;
    readonly recallMs: ReturnType<typeof distribution>;
    readonly writeMs: ReturnType<typeof distribution>;
    readonly ops: number;
    readonly opsPerRecall: number;
    readonly dbSizeKb: number;
    readonly refoldMs: number;
  }> = [];
  let day = 0;
  let recalls = 0;
  let recallOps = 0;
  const hooks: RunHooks = {
    open: (policy, options) => {
      const memory = (engine.open ?? openPolicy)(policy, options);
      return {
        ...memory,
        markUsed: (ids) => {
          const before = memory.store.opCount();
          memory.markUsed(ids);
          recalls += 1;
          recallOps += memory.store.opCount() - before;
          day = (options.clock.now - T0) / DAY_MS;
        },
      };
    },
    checkpoints: false,
    time: (kind, run) => {
      const ms = elapsed(run);
      if (kind === "write") writes.push({ day, ms });
    },
    atCheckpoint: (memory, at) => {
      const year = YEARS.findIndex((checkpoint) => checkpoint === at) + 1;
      if (year === 0) return;
      const recallMs: Array<number> = [];
      const queries = world.evaluation(at);
      for (let round_ = 0; round_ <= BATTERY_ROUNDS; round_ += 1) {
        for (const query of queries) {
          const ms = elapsed(() => void memory.recall(query.text, query.repo));
          // The first round fills caches, as the turns before it would have.
          if (round_ > 0) recallMs.push(ms);
        }
      }
      const copy = NodePath.join(dir, `${name}-${year}.db`);
      memory.store.db.prepare("VACUUM INTO ?").run(copy);
      const store = engine.reopen(copy);
      const refolds = [elapsed(() => store.rebuild())];
      // Slow refolds need no repeat to be told apart; fast ones do.
      while (refolds.length < 3 && refolds[0]! < 3_000)
        refolds.push(elapsed(() => store.rebuild()));
      store.close();
      years.push({
        year,
        recallMs: distribution(recallMs),
        writeMs: distribution(
          writes.filter((write) => write.day > at - WRITE_WINDOW_DAYS).map((write) => write.ms),
        ),
        ops: memory.store.opCount(),
        opsPerRecall: round(recallOps / recalls, 2),
        dbSizeKb: databaseKb(memory.store),
        refoldMs: round(percentile(refolds, 0.5), 1),
      });
    },
  };
  simulate("full", world, { ...hooks, path: NodePath.join(dir, `${name}.db`) });
  return years;
};

export const runLatency = async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "growthring-latency-"));
  const v1 = await loadV1();
  try {
    const world = buildWorld(SEED, 1_095);
    console.log("latency: v2");
    const v2Years = measure(world, dir, "v2", {
      reopen: (path) => MemoryStore.open({ storage: openNodeSqlite(path) }),
    });
    console.log("latency: v1");
    const v1Years = measure(world, dir, "v1", {
      open: openV1(v1),
      reopen: (path) => v1.MemoryStore.open({ storage: v1.openNodeSqlite(path) }),
    });
    return {
      setup: {
        seed: SEED,
        v1Commit: V1_COMMIT,
        journal: "WAL, synchronous=NORMAL",
        recallBudgetTokens: RECALL_BUDGET,
        recallSamples: `evaluation queries x ${BATTERY_ROUNDS}, one warm-up round dropped`,
        writeSamples: `every write of the ${WRITE_WINDOW_DAYS} days before the checkpoint`,
        vectors: false,
      },
      starvation: runStarvation(),
      v1: v1Years,
      v2: v2Years,
    };
  } finally {
    v1.remove();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
};

export type Latency = Awaited<ReturnType<typeof runLatency>>;
