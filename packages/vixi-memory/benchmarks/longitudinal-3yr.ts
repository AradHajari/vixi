/**
 * Three simulated years, eight memory policies, ten seeds, on the real `MemoryStore`.
 *
 *   node benchmarks/longitudinal-3yr.ts [--quick] [--seeds 10] [--jobs 6] [--out benchmarks/results]
 *     [--skip-latency | --only-latency]
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeWorkerThreads from "node:worker_threads";

import { WORKING_SET_CAP } from "../src/core/consolidate.ts";
import { runLatency, runStarvation } from "./latency.ts";
import { POLICIES, type Policy } from "./policies.ts";
import {
  CHECKPOINTS,
  TOP,
  type CheckpointMetrics,
  type DriftProbe,
  type RunResult,
} from "./simulate.ts";
import { round, summarize, type Summary } from "./statistics.ts";
import type { Job, JobResult } from "./worker.ts";

const FULL_DAYS = 1_095;
/** 120 days of three policies: enough to notice breakage in about two seconds. */
export const QUICK = {
  days: 120,
  seeds: [1],
  policies: ["full", "add-only", "decay-only"],
  checkpoints: [120],
  everyNthQuery: 4,
} as const satisfies MatrixOptions;

export const METRICS = [
  "mrr",
  "precisionAt5",
  "recallAt5",
  "staleIntrusionRate",
  "identityRetention",
  "activeCount",
  "activeWithAsleepCount",
  "totalStoredCount",
  "opCount",
  "dbSizeKb",
] as const satisfies ReadonlyArray<keyof CheckpointMetrics>;
export type Metric = (typeof METRICS)[number];

const DRIFT_METRICS = [
  "activeRate",
  "surfacedRate",
  "weight",
  "liveWeight",
  "checkupCards",
  "checkupUntrue",
] as const satisfies ReadonlyArray<keyof DriftProbe>;

export interface MatrixOptions {
  readonly days: number;
  readonly seeds: ReadonlyArray<number>;
  readonly policies: ReadonlyArray<Policy>;
  readonly checkpoints?: ReadonlyArray<number> | undefined;
  readonly everyNthQuery?: number | undefined;
  readonly jobs?: number | undefined;
  /** Runs the first seed a second time and requires the same numbers. */
  readonly verify?: boolean | undefined;
  readonly onDone?: ((done: number, total: number) => void) | undefined;
}

const runJobs = async (
  jobs: ReadonlyArray<Job>,
  concurrency: number,
  onDone?: (done: number, total: number) => void,
): Promise<ReadonlyArray<JobResult>> => {
  const results: Array<JobResult> = [];
  let next = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, () => {
    const worker = new NodeWorkerThreads.Worker(new URL("./worker.ts", import.meta.url));
    return new Promise<void>((resolve, reject) => {
      let current = -1;
      const advance = () => {
        current = next;
        next += 1;
        if (current >= jobs.length) resolve(worker.terminate().then(() => undefined));
        else {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- A Node worker, not a window.
          worker.postMessage(jobs[current]!);
        }
      };
      worker.on("message", (result: JobResult) => {
        results[current] = result;
        done += 1;
        onDone?.(done, jobs.length);
        advance();
      });
      worker.on("error", reject);
      advance();
    });
  });
  await Promise.all(workers);
  return results;
};

/** File size depends on the SQLite build, so it stays out of what must match everywhere. */
const comparable = (runs: ReadonlyArray<RunResult>) =>
  JSON.stringify(runs, (key, value: unknown) =>
    key === "dbSizeKb" ? undefined : typeof value === "number" ? round(value, 9) : value,
  );

const hashOf = (runs: ReadonlyArray<RunResult>) =>
  NodeCrypto.createHash("sha256").update(comparable(runs)).digest("hex");

const numbers = (values: ReadonlyArray<number | null>) =>
  values.filter((value): value is number => value !== null);

const rounded = (summary: Summary): Summary => ({
  n: summary.n,
  mean: round(summary.mean),
  std: round(summary.std),
  ci95: round(summary.ci95),
});

const summaryOrNull = (values: ReadonlyArray<number | null>) => {
  const present = numbers(values);
  return present.length === 0 ? null : rounded(summarize(present));
};

const mapKeys = <K extends string, V>(keys: ReadonlyArray<K>, of: (key: K) => V) =>
  Object.fromEntries(keys.map((key) => [key, of(key)])) as Record<K, V>;

const aggregate = (runs: ReadonlyArray<RunResult>, days: ReadonlyArray<number>) =>
  days.map((day) => {
    const points = runs.map((run) => run.checkpoints.find((point) => point.day === day)!);
    return {
      day,
      ...mapKeys(METRICS, (metric) => rounded(summarize(points.map((point) => point[metric])))),
      mrrBySlice: mapKeys(["preferences", "repo", "identity", "reawakened"], (slice) =>
        summaryOrNull(points.map((point) => point.mrrBySlice[slice])),
      ),
      staleByReason: mapKeys(["outdated", "drifted", "expired_note", "wrong_repo"], (reason) =>
        summaryOrNull(points.map((point) => point.staleByReason[reason])),
      ),
      drift: mapKeys(DRIFT_METRICS, (metric) =>
        summaryOrNull(points.map((point) => point.drift[metric])),
      ),
    };
  });

export const runMatrix = async (options: MatrixOptions) => {
  const cases = options.policies.flatMap((policy) =>
    options.seeds.map((seed): Job => ({
      policy,
      seed,
      days: options.days,
      checkpoints: options.checkpoints,
      everyNthQuery: options.everyNthQuery,
    })),
  );
  const repeats =
    options.verify === true ? cases.filter((job) => job.seed === options.seeds[0]) : [];
  // Two efficiency cores' worth of slack keeps the machine usable for whoever is on it.
  const concurrency = options.jobs ?? Math.max(1, NodeOS.availableParallelism() - 2);
  const results = await runJobs([...cases, ...repeats], concurrency, options.onDone);
  const runs = results.slice(0, cases.length).map((result) => result.run);
  for (const [index, job] of repeats.entries()) {
    const first = runs[cases.indexOf(job)]!;
    if (comparable([first]) !== comparable([results[cases.length + index]!.run])) {
      throw new Error(`${job.policy} gave different numbers for seed ${job.seed} the second time.`);
    }
  }
  const of = (policy: Policy) => runs.filter((run) => run.policy === policy);
  const days = runs[0]!.checkpoints.map((point) => point.day);
  const last = days.at(-1)!;
  const atEnd = (run: RunResult) => run.checkpoints.find((point) => point.day === last)!;
  return {
    deterministicHash: hashOf(runs),
    repeatedSeed: repeats.length === 0 ? null : options.seeds[0]!,
    workloads: options.seeds.map((seed) => ({
      seed,
      ...results[cases.findIndex((job) => job.seed === seed)]!.totals,
    })),
    aggregate: mapKeys(options.policies, (policy) => aggregate(of(policy), days)),
    /** `full` minus the ablation, seed by seed: the seeds share a workload, so this is the test. */
    pairedFinal: mapKeys(
      options.policies.filter((policy) => policy !== "full"),
      (policy) =>
        mapKeys(METRICS, (metric) => {
          const others = of(policy);
          return rounded(
            summarize(of("full").map((run, i) => atEnd(run)[metric] - atEnd(others[i]!)[metric])),
          );
        }),
    ),
    trajectory: mapKeys(options.policies, (policy) => {
      const all = of(policy);
      return all[0]!.trajectory.map(({ day }, index) => ({
        day,
        ...rounded(summarize(all.map((run) => run.trajectory[index]!.activeCount))),
      }));
    }),
    runs,
  };
};

export type Matrix = Awaited<ReturnType<typeof runMatrix>>;

const git = (...args: ReadonlyArray<string>) => {
  try {
    return NodeChildProcess.execFileSync("git", args, {
      cwd: import.meta.dirname,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
};

export const environment = () => ({
  gitCommit: git("rev-parse", "HEAD"),
  /** Uncommitted engine or harness code; results themselves do not count. */
  gitDirty: git("status", "--porcelain", "--", "..", ":!results") !== "",
  node: process.version,
  sqlite: process.versions.sqlite,
  platform: `${process.platform}-${process.arch}`,
  cpu: NodeOS.cpus()[0]?.model ?? "unknown",
});

export interface Results {
  readonly environment: ReturnType<typeof environment>;
  readonly config: {
    readonly days: number;
    readonly seeds: ReadonlyArray<number>;
    readonly policies: ReadonlyArray<Policy>;
    readonly checkpoints: ReadonlyArray<number>;
    readonly top: number;
    readonly workingSetCap: number;
  };
  readonly results: Matrix;
}

const writeJson = (path: string, value: unknown) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, `${JSON.stringify(value, null, 1)}\n`);
  console.log(`wrote ${path}`);
};

const show = (summary: Summary, digits: number) =>
  `${summary.mean.toFixed(digits)}±${summary.ci95.toFixed(digits)}`;

const printFinal = (matrix: Matrix, policies: ReadonlyArray<Policy>) =>
  console.table(
    Object.fromEntries(
      policies.map((policy) => {
        const end = matrix.aggregate[policy].at(-1)!;
        return [
          policy,
          {
            mrr: show(end.mrr, 3),
            "p@5": show(end.precisionAt5, 3),
            "r@5": show(end.recallAt5, 3),
            stale: show(end.staleIntrusionRate, 3),
            identity: show(end.identityRetention, 3),
            active: show(end.activeCount, 0),
            stored: show(end.totalStoredCount, 0),
            ops: show(end.opCount, 0),
            "db KB": show(end.dbSizeKb, 0),
          },
        ];
      }),
    ),
  );

const main = async () => {
  const { values } = NodeUtil.parseArgs({
    options: {
      seeds: { type: "string", default: "10" },
      jobs: { type: "string" },
      quick: { type: "boolean", default: false },
      out: { type: "string", default: NodePath.join(import.meta.dirname, "results") },
      "skip-latency": { type: "boolean", default: false },
      "only-latency": { type: "boolean", default: false },
    },
  });
  if (!values["only-latency"]) {
    const jobs = values.jobs === undefined ? undefined : Number(values.jobs);
    if (values.quick) {
      // Prints only: a smoke run must not replace the published numbers.
      const quick = await runMatrix({ ...QUICK, jobs });
      printFinal(quick, QUICK.policies);
      console.log(`deterministicHash ${quick.deterministicHash}`);
      console.log("45 dead rows, live matches found:", runStarvation().found);
      return;
    }
    const seeds = Array.from(
      { length: Math.max(1, Number(values.seeds)) },
      (_, index) => index + 1,
    );
    const results = await runMatrix({
      days: FULL_DAYS,
      seeds,
      policies: POLICIES,
      checkpoints: CHECKPOINTS,
      jobs,
      verify: true,
      onDone: (done, total) => console.log(`${done}/${total}`),
    });
    printFinal(results, POLICIES);
    console.log(`deterministicHash ${results.deterministicHash}`);
    writeJson(NodePath.join(values.out, "results.json"), {
      environment: environment(),
      config: {
        days: FULL_DAYS,
        seeds,
        policies: POLICIES,
        checkpoints: CHECKPOINTS,
        top: TOP,
        workingSetCap: WORKING_SET_CAP,
      },
      results,
    } satisfies Results);
  }
  if (!values["skip-latency"]) {
    writeJson(NodePath.join(values.out, "latency.json"), {
      environment: environment(),
      ...(await runLatency()),
    });
  }
};

if (import.meta.main) await main();
